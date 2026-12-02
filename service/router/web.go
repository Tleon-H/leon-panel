package router

import (
	"bytes"
	"compress/gzip"
	"fmt"
	"io"
	"net/http"
	"os"
	pathpkg "path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"leon-panel/global"
	"leon-panel/lib/cmn"
	"leon-panel/router/openness"
	"leon-panel/router/panel"
	"leon-panel/router/system"

	"github.com/gin-gonic/gin"
)

// hashFrontendRoutes 是 src/router/index.ts 里除首页和兜底匹配以外的具体页面。
// 前端使用 hash history，所以登录页的真实地址是 /#/login。
// 这里只给这些地址一个入口，不把未知路径、缺失文件或接口回成页面。
var hashFrontendRoutes = []string{"/login", "/404", "/500", "/test", "/clear"}

const (
	// UploadContentSecurityPolicy 将用户上传文件（包括 SVG）在直接访问时隔离到独立沙箱源并禁用脚本执行，
	// 同时不影响页面通过 <img> 引用同源图片或 SVG 的正常渲染。
	UploadContentSecurityPolicy = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox"
	UploadContentTypeOptions    = "nosniff"

	IndexCacheControl     = "no-cache"
	WallpaperCacheControl = "no-cache"
	AssetCacheControl     = "public, max-age=31536000, immutable"

	legacyCustomMetaPlaceholder = "<!--LEON_LEGACY_CUSTOM_META-->"
)

func assetCacheControlForPath(reqPath string) string {
	if strings.HasPrefix(reqPath, "/assets/wallpapers/") {
		return WallpaperCacheControl
	}
	return AssetCacheControl
}

var gzipWriterPool = sync.Pool{
	New: func() any {
		return gzip.NewWriter(io.Discard)
	},
}

func isCompressibleStaticPath(reqPath string) bool {
	if reqPath == "/" {
		return true
	}
	switch strings.ToLower(pathpkg.Ext(reqPath)) {
	case ".html", ".js", ".mjs", ".css", ".svg", ".json", ".txt", ".xml":
		return true
	default:
		return false
	}
}

func parseEncodingQuality(params []string) (float64, bool) {
	q := 1.0
	for _, param := range params {
		k, v, ok := strings.Cut(strings.TrimSpace(param), "=")
		if !ok || !strings.EqualFold(strings.TrimSpace(k), "q") {
			continue
		}
		parsed, err := strconv.ParseFloat(strings.TrimSpace(v), 64)
		if err != nil || parsed < 0 || parsed > 1 {
			return 0, false
		}
		q = parsed
	}
	return q, true
}

func acceptsGzipEncoding(headers []string) bool {
	hasExplicit := false
	explicitQ := 0.0
	hasWildcard := false
	wildcardQ := 0.0

	for _, header := range headers {
		for _, item := range strings.Split(header, ",") {
			parts := strings.Split(strings.TrimSpace(item), ";")
			coding := strings.TrimSpace(parts[0])
			if coding == "" {
				continue
			}
			isGzip := strings.EqualFold(coding, "gzip") || strings.EqualFold(coding, "x-gzip")
			isWild := coding == "*"
			if !isGzip && !isWild {
				continue
			}
			q, ok := parseEncodingQuality(parts[1:])
			if isGzip {
				hasExplicit = true
				if ok && q > explicitQ {
					explicitQ = q
				}
			} else if isWild {
				hasWildcard = true
				if ok && q > wildcardQ {
					wildcardQ = q
				}
			}
		}
	}

	if hasExplicit {
		return explicitQ > 0
	}
	if hasWildcard {
		return wildcardQ > 0
	}
	return false
}

func addVaryAcceptEncoding(h http.Header) {
	for _, existing := range h.Values("Vary") {
		for _, token := range strings.Split(existing, ",") {
			if strings.EqualFold(strings.TrimSpace(token), "Accept-Encoding") {
				return
			}
		}
	}
	h.Add("Vary", "Accept-Encoding")
}

type cacheControlResponseWriter struct {
	gin.ResponseWriter
	resolveCacheControl func() string
	committed           bool
}

func (w *cacheControlResponseWriter) prepareHeaders() {
	if w.committed {
		return
	}
	w.committed = true
	code := w.Status()
	if code == http.StatusOK || code == http.StatusPartialContent || code == http.StatusNotModified {
		w.Header().Set("Cache-Control", w.resolveCacheControl())
	}
}

func (w *cacheControlResponseWriter) WriteHeader(code int) {
	w.ResponseWriter.WriteHeader(code)
}

func (w *cacheControlResponseWriter) WriteHeaderNow() {
	w.prepareHeaders()
	w.ResponseWriter.WriteHeaderNow()
}

func (w *cacheControlResponseWriter) Write(p []byte) (int, error) {
	if !w.Written() {
		if w.Status() == 0 {
			w.ResponseWriter.WriteHeader(http.StatusOK)
		}
		w.prepareHeaders()
	}
	return w.ResponseWriter.Write(p)
}

func (w *cacheControlResponseWriter) WriteString(s string) (int, error) {
	return w.Write([]byte(s))
}

func staticCacheControlMiddleware(resolve func(reqPath string) string) gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.Request.Method != http.MethodGet && c.Request.Method != http.MethodHead {
			c.Next()
			return
		}
		origWriter := c.Writer
		reqPath := c.Request.URL.Path
		cw := &cacheControlResponseWriter{
			ResponseWriter:      origWriter,
			resolveCacheControl: func() string { return resolve(reqPath) },
		}
		c.Writer = cw
		defer func() {
			cw.prepareHeaders()
			c.Writer = origWriter
		}()
		c.Next()
	}
}

type gzipResponseWriter struct {
	gin.ResponseWriter
	request     *http.Request
	acceptsGzip bool
	committed   bool
	compressing bool
	gz          *gzip.Writer
}

func (w *gzipResponseWriter) prepareHeaders() {
	if w.committed {
		return
	}
	w.committed = true

	code := w.Status()
	if code == http.StatusOK || code == http.StatusPartialContent || code == http.StatusNotModified {
		addVaryAcceptEncoding(w.Header())
	}

	shouldCompress := w.acceptsGzip &&
		code == http.StatusOK &&
		w.Header().Get("Content-Encoding") == ""

	if shouldCompress {
		w.Header().Set("Content-Encoding", "gzip")
		w.Header().Set("Accept-Ranges", "none")
		w.Header().Del("Content-Length")
		if w.request.Method == http.MethodGet {
			gz := gzipWriterPool.Get().(*gzip.Writer)
			gz.Reset(w.ResponseWriter)
			w.gz = gz
			w.compressing = true
		}
	}
}

func (w *gzipResponseWriter) WriteHeader(code int) {
	w.ResponseWriter.WriteHeader(code)
}

func (w *gzipResponseWriter) WriteHeaderNow() {
	w.prepareHeaders()
	w.ResponseWriter.WriteHeaderNow()
}

func (w *gzipResponseWriter) Write(p []byte) (int, error) {
	if !w.Written() {
		if w.Status() == 0 {
			w.ResponseWriter.WriteHeader(http.StatusOK)
		}
		w.prepareHeaders()
	}
	if w.compressing && w.gz != nil {
		return w.gz.Write(p)
	}
	return w.ResponseWriter.Write(p)
}

func (w *gzipResponseWriter) WriteString(s string) (int, error) {
	return w.Write([]byte(s))
}

func (w *gzipResponseWriter) Flush() {
	if w.compressing && w.gz != nil {
		_ = w.gz.Flush()
	}
	w.ResponseWriter.Flush()
}

func (w *gzipResponseWriter) close() {
	w.prepareHeaders()
	if w.gz != nil {
		_ = w.gz.Close()
		w.gz.Reset(io.Discard)
		gzipWriterPool.Put(w.gz)
		w.gz = nil
		w.compressing = false
	}
}

func staticGzipMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		if !isCompressibleStaticPath(c.Request.URL.Path) {
			c.Next()
			return
		}
		if c.Request.Method != http.MethodGet && c.Request.Method != http.MethodHead {
			c.Next()
			return
		}

		origWriter := c.Writer
		gw := &gzipResponseWriter{
			ResponseWriter: origWriter,
			request:        c.Request,
			acceptsGzip:    acceptsGzipEncoding(c.Request.Header.Values("Accept-Encoding")),
		}
		c.Writer = gw
		defer func() {
			gw.close()
			c.Writer = origWriter
		}()

		c.Next()
	}
}

func uploadSecurityHeadersMiddleware(c *gin.Context) {
	c.Header("Content-Security-Policy", UploadContentSecurityPolicy)
	c.Header("X-Content-Type-Options", UploadContentTypeOptions)
	c.Next()
}

func detectLegacyCustomAssets(webPath string) (string, int, time.Time) {
	var latest time.Time
	hasCSS := false
	hasJS := false

	if dirInfo, err := os.Stat(filepath.Join(webPath, "custom")); err == nil && dirInfo.IsDir() {
		latest = dirInfo.ModTime()
	}
	if cssInfo, err := os.Stat(filepath.Join(webPath, "custom", "index.css")); err == nil && !cssInfo.IsDir() {
		hasCSS = true
		if cssInfo.ModTime().After(latest) {
			latest = cssInfo.ModTime()
		}
	}
	if jsInfo, err := os.Stat(filepath.Join(webPath, "custom", "index.js")); err == nil && !jsInfo.IsDir() {
		hasJS = true
		if jsInfo.ModTime().After(latest) {
			latest = jsInfo.ModTime()
		}
	}

	mask := 0
	var parts []string
	if hasCSS {
		mask |= 1
		parts = append(parts, "css")
	}
	if hasJS {
		mask |= 2
		parts = append(parts, "js")
	}
	if len(parts) == 0 {
		return "none", mask, latest
	}
	return strings.Join(parts, ","), mask, latest
}

func serveIndexHandler(webPath string) gin.HandlerFunc {
	indexPath := filepath.Join(webPath, "index.html")
	return func(c *gin.Context) {
		info, err := os.Stat(indexPath)
		if err != nil || info.IsDir() {
			c.Status(http.StatusNotFound)
			return
		}
		raw, err := os.ReadFile(indexPath)
		if err != nil {
			c.Status(http.StatusInternalServerError)
			return
		}

		metaContent, mask, customMod := detectLegacyCustomAssets(webPath)
		effectiveMod := info.ModTime()
		if customMod.After(effectiveMod) {
			effectiveMod = customMod
		}

		if bytes.Contains(raw, []byte(legacyCustomMetaPlaceholder)) {
			metaTag := fmt.Sprintf(`<meta name="leon-legacy-custom" content="%s">`, metaContent)
			raw = bytes.ReplaceAll(raw, []byte(legacyCustomMetaPlaceholder), []byte(metaTag))
		}

		etag := fmt.Sprintf(`W/"%x-%x-%d"`, info.Size(), effectiveMod.UnixNano(), mask)
		c.Header("ETag", etag)
		http.ServeContent(c.Writer, c.Request, "index.html", effectiveMod, bytes.NewReader(raw))
	}
}

// NewEngine 组装接口、静态文件和前端入口。上传目录按统一的公开 URL 前缀挂载，并兼容历史旧前缀，均附加安全响应头。
func NewEngine(webPath, sourcePath string) *gin.Engine {
	engine := gin.Default()
	rootRouter := engine.Group("/")
	routerGroup := rootRouter.Group("api")

	system.Init(routerGroup)
	panel.Init(routerGroup)
	openness.Init(routerGroup)

	rootGroup := engine.Group("/", staticGzipMiddleware(), staticCacheControlMiddleware(func(string) string { return IndexCacheControl }))
	indexHandler := serveIndexHandler(webPath)
	rootGroup.GET("/", indexHandler)
	rootGroup.HEAD("/", indexHandler)

	assetsGroup := engine.Group("/", staticGzipMiddleware(), staticCacheControlMiddleware(assetCacheControlForPath))
	assetsGroup.Static("/assets", webPath+"/assets")

	customGroup := engine.Group("/", staticGzipMiddleware())
	customGroup.Static("/custom", webPath+"/custom")

	svgGroup := engine.Group("/", staticGzipMiddleware())
	svgGroup.StaticFile("/favicon.svg", webPath+"/favicon.svg")
	svgGroup.StaticFile("/favicon-black.svg", webPath+"/favicon-black.svg")

	engine.StaticFile("/favicon.ico", webPath+"/favicon.ico")
	engine.StaticFile("/apple-touch-icon.png", webPath+"/apple-touch-icon.png")
	engine.StaticFile("/pwa-192x192.png", webPath+"/pwa-192x192.png")
	engine.StaticFile("/pwa-512x512.png", webPath+"/pwa-512x512.png")

	for _, prefix := range cmn.UploadRoutePrefixes(sourcePath) {
		uploadsGroup := engine.Group(prefix, uploadSecurityHeadersMiddleware)
		uploadsGroup.Static("/", sourcePath)
	}

	for _, route := range hashFrontendRoutes {
		registerHashEntry(engine, route)
	}
	return engine
}

func registerHashEntry(engine *gin.Engine, route string) {
	engine.Any(route, func(c *gin.Context) {
		if c.Request.Method != http.MethodGet && c.Request.Method != http.MethodHead {
			c.Header("Allow", "GET, HEAD")
			c.Status(http.StatusMethodNotAllowed)
			return
		}
		location, ok := hashLocation(route, c.Request.URL.RawQuery)
		if !ok {
			c.Status(http.StatusBadRequest)
			return
		}
		c.Header("Location", location)
		c.Status(http.StatusFound)
	})
}

func hashLocation(route, rawQuery string) (string, bool) {
	if strings.ContainsAny(rawQuery, "\r\n\x00") {
		return "", false
	}
	location := "/#" + route
	if rawQuery != "" {
		location += "?" + rawQuery
	}
	return location, true
}

// InitRouters 保持原来的监听地址由调用方传入，这里不改绑定方式。
func InitRouters(addr string) error {
	engine := NewEngine("./web", global.Config.GetValueString("base", "source_path"))
	global.Logger.Info("Leon Panel is started. Listening and serving HTTP on ", addr)
	return engine.Run(addr)
}
