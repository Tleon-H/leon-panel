package router

import (
	"compress/gzip"
	"io"
	"net/http"
	pathpkg "path"
	"strconv"
	"strings"
	"sync"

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

func acceptsGzipEncoding(header string) bool {
	for _, item := range strings.Split(header, ",") {
		parts := strings.Split(strings.TrimSpace(item), ";")
		coding := strings.TrimSpace(parts[0])
		if !strings.EqualFold(coding, "gzip") && !strings.EqualFold(coding, "x-gzip") {
			continue
		}
		q := 1.0
		for _, param := range parts[1:] {
			k, v, ok := strings.Cut(strings.TrimSpace(param), "=")
			if !ok || !strings.EqualFold(strings.TrimSpace(k), "q") {
				continue
			}
			parsed, err := strconv.ParseFloat(strings.TrimSpace(v), 64)
			if err != nil || parsed <= 0 {
				q = 0
			} else {
				q = parsed
			}
		}
		if q > 0 {
			return true
		}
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
	if code == http.StatusOK || code == http.StatusNotModified {
		addVaryAcceptEncoding(w.Header())
	}

	shouldCompress := w.acceptsGzip &&
		code == http.StatusOK &&
		w.request.Header.Get("Range") == "" &&
		w.Header().Get("Content-Encoding") == ""

	if shouldCompress {
		w.Header().Set("Content-Encoding", "gzip")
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
			acceptsGzip:    acceptsGzipEncoding(c.Request.Header.Get("Accept-Encoding")),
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

// NewEngine 组装接口、静态文件和前端入口。上传目录按统一的公开 URL 前缀挂载，并兼容历史旧前缀，均附加安全响应头。
func NewEngine(webPath, sourcePath string) *gin.Engine {
	engine := gin.Default()
	rootRouter := engine.Group("/")
	routerGroup := rootRouter.Group("api")

	system.Init(routerGroup)
	panel.Init(routerGroup)
	openness.Init(routerGroup)

	rootGroup := engine.Group("/", staticGzipMiddleware(), staticCacheControlMiddleware(func(string) string { return IndexCacheControl }))
	rootGroup.StaticFile("/", webPath+"/index.html")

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
