package router

import (
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf16"

	"leon-panel/global"
	"leon-panel/lib/cmn"
	"leon-panel/lib/cmn/systemSetting"
	"leon-panel/lib/sessionguard"
	"leon-panel/models"
	"leon-panel/models/datatype"

	"github.com/PuerkitoBio/goquery"
	"github.com/gin-gonic/gin"
	"golang.org/x/net/html"
	"gorm.io/gorm"
)

var uploadTypes = map[string]string{
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
	".gif": "image/gif", ".webp": "image/webp", ".ico": "image/x-icon", ".svg": "image/svg+xml",
	// Read-only compatibility for images from pre-validation batch uploads.
	".avif": "image/avif", ".bmp": "image/bmp", ".apng": "image/apng", ".jfif": "image/jpeg",
}

type uploadStore struct {
	root     string
	prefixes []string
}

func newUploadStore(sourcePath string) uploadStore {
	store := uploadStore{sourcePath, cmn.UploadRoutePrefixes(sourcePath)}
	// A root changed from "uploads" to "./uploads" still has the same files.
	if clean := filepath.Clean(sourcePath); cmn.UploadPublicPrefix(clean) == store.prefixes[0] {
		store.prefixes = cmn.UploadRoutePrefixes(clean)
	}
	return store
}

func registerUploadRoutes(engine *gin.Engine, sourcePath string) {
	store := newUploadStore(sourcePath)
	for _, prefix := range store.prefixes {
		group := engine.Group(prefix, uploadSecurityHeadersMiddleware)
		group.GET("/*filepath", store.read)
		group.HEAD("/*filepath", store.read)
	}
	// The browser sends its tab's token only to this fixed endpoint. Never
	// forward it to a custom image URL, even if it looks like a local upload.
	engine.POST("/api/file/media", uploadSecurityHeadersMiddleware, store.read)
}

// A custom upload root under the static tree (or a link to it) must not
// provide a second, permanently cacheable URL for the same private image.
func preventUploadAlias(staticDir, source string) gin.HandlerFunc {
	store := newUploadStore(source)
	dated := regexp.MustCompile(`^[0-9]{4}/[0-9]{1,2}/[0-9]{1,2}/`)
	real := func(name string) string {
		if name == "" {
			return ""
		}
		abs, err := filepath.Abs(name)
		if err != nil {
			return ""
		}
		resolved, _ := filepath.EvalSymlinks(abs)
		return resolved
	}
	return func(c *gin.Context) {
		target := real(filepath.Join(staticDir, path.Clean("/"+c.Param("filepath"))))
		if target == "" {
			return // The static handler handles missing resources.
		}
		root := real(source)
		block := cmn.ProtectedUploadPath(target)
		if rel, err := filepath.Rel(root, target); root != "" && err == nil && filepath.IsLocal(rel) {
			// If a legacy source_path covers the whole static directory,
			// preserve the bundle itself, excluding dated and tracked uploads.
			base, _ := filepath.Rel(root, real(staticDir))
			rel = filepath.ToSlash(rel)
			if !filepath.IsLocal(base) || dated.MatchString(rel) {
				block = true
			} else if uploadTypes[strings.ToLower(path.Ext(rel))] != "" {
				var count int64
				block = block || global.Db == nil || global.Db.Unscoped().Model(&models.File{}).
					Where("src IN ?", store.storedPaths(rel)).Count(&count).Error != nil || count != 0
			}
		}
		if block {
			c.Header("Cache-Control", "private, no-store")
			c.AbortWithStatus(http.StatusNotFound)
		}
	}
}

func (s uploadStore) relativePath(p string) string {
	for _, prefix := range s.prefixes {
		if rel, ok := strings.CutPrefix(p, prefix+"/"); ok {
			return strings.TrimLeft(rel, "/")
		}
	}
	return ""
}

func (s uploadStore) read(c *gin.Context) {
	p := c.Request.URL.Path
	if c.Request.Method == http.MethodPost {
		raw, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, 8192))
		if err != nil {
			c.Status(http.StatusBadRequest)
			return
		}
		p, err = url.PathUnescape(string(raw))
		if err != nil || !strings.HasPrefix(p, "/") {
			c.Status(http.StatusBadRequest)
			return
		}
		if s.relativePath(p) == "" {
			// Non-upload same-origin resources retain normal browser loading.
			c.Status(http.StatusNoContent)
			return
		}
	}
	rel := s.relativePath(p)
	contentType := uploadTypes[strings.ToLower(path.Ext(rel))]
	if contentType == "" || !fs.ValidPath(rel) || strings.ContainsAny(rel, "\\\x00") ||
		s.root == "" || global.Db == nil || !s.authorized(c, rel) {
		c.Status(http.StatusNotFound)
		return
	}

	f := s.open(rel)
	if f == nil {
		c.Status(http.StatusNotFound)
		return
	}
	defer f.Close()
	c.Header("Content-Type", contentType)
	// Do not let a previous session's Last-Modified revalidate old bytes.
	http.ServeContent(c.Writer, c.Request, path.Base(rel), time.Time{}, f)
}

// Reject links even within the root: the target could belong to a different
// account. Serve the open descriptor, never a second path-based lookup.
func (s uploadStore) open(rel string) *os.File {
	if cmn.ProtectedUploadPath(filepath.Join(s.root, rel)) {
		return nil
	}
	root, err := os.OpenRoot(s.root)
	if err != nil {
		return nil
	}
	defer root.Close()
	var info fs.FileInfo
	current := ""
	for part := range strings.SplitSeq(rel, "/") {
		current = filepath.Join(current, part)
		info, err = root.Lstat(current)
		if err != nil || info.Mode()&fs.ModeSymlink != 0 {
			return nil
		}
	}
	if !info.Mode().IsRegular() {
		return nil
	}
	f, err := root.Open(current)
	if err != nil {
		return nil
	}
	actual, err := f.Stat()
	if err != nil || !os.SameFile(info, actual) {
		f.Close()
		return nil
	}
	return f
}

func (s uploadStore) storedPaths(rel string) []string {
	clean := path.Clean(filepath.ToSlash(s.root))
	roots := []string{clean}
	if !path.IsAbs(clean) {
		roots = append(roots, "./"+clean)
	}
	paths := []string{filepath.ToSlash(s.root) + "/" + rel}
	for _, prefix := range append(roots, s.prefixes...) {
		// Earlier uploads appended "/" even if source_path already ended in one.
		paths = append(paths, prefix+"/"+rel, prefix+"//"+rel)
	}
	return paths
}

func (s uploadStore) authorized(c *gin.Context, rel string) bool {
	db := global.Db.WithContext(c.Request.Context())
	var viewer models.User
	if token := c.GetHeader("token"); token != "" {
		user, status, err := sessionguard.ResolveSession(db, global.UserToken, global.CUserToken, token, viewer.GetUserInfoByToken)
		if err != nil || status != sessionguard.TokenResolveActive {
			return false
		}
		viewer = user
	}
	file, err := models.FindUploadedImage(db, s.storedPaths(rel))
	if err != nil {
		return false
	}
	if viewer.ID != 0 && (viewer.ID == file.UserId || file.IsPublic) {
		return activeMediaUsers(db, viewer.ID, file.UserId)
	}

	// The public homepage is an explicit, separate grant. Neither a public
	// gallery flag alone nor a reference to another account's private file
	// permits guest access. Read the live setting so revocation is immediate.
	var settings []models.SystemSetting
	var publicID uint
	if err := db.Where("config_name = ?", systemSetting.PANEL_PUBLIC_USER_ID).Limit(2).Find(&settings).Error; err != nil ||
		len(settings) != 1 || json.Unmarshal([]byte(settings[0].ConfigValue), &publicID) != nil || publicID == 0 ||
		(publicID != file.UserId && !file.IsPublic) || !activeMediaUsers(db, publicID, file.UserId) {
		return false
	}
	return s.onPublicHome(db, publicID, rel)
}

func activeMediaUsers(db *gorm.DB, viewer, owner uint) bool {
	var count int64
	want := int64(1)
	if viewer != owner {
		want++
	}
	return db.Model(&models.User{}).Where("id IN ? AND status = ?", []uint{viewer, owner}, 1).Count(&count).Error == nil && count == want
}

func (s uploadStore) onPublicHome(db *gorm.DB, id uint, rel string) bool {
	matches := func(src string) bool {
		u, err := url.Parse(strings.TrimSpace(src))
		if err != nil || u.User != nil || u.Opaque != "" || strings.Contains(src, "\\") ||
			s.relativePath("/"+strings.TrimPrefix(strings.TrimPrefix(u.Path, "./"), "/")) != rel {
			return false
		}
		if u.Host == "" {
			return u.Scheme == "" && !strings.HasPrefix(strings.TrimSpace(src), "//")
		}
		// Only an explicitly configured site origin can make an absolute
		// reference public. An inbound Host header cannot grant access.
		var site models.SystemSetting
		var app systemSetting.ApplicationSetting
		if db.Where("config_name = ?", systemSetting.SYSTEM_APPLICATION).Limit(1).Find(&site).Error != nil ||
			json.Unmarshal([]byte(site.ConfigValue), &app) != nil {
			return false
		}
		origin, err := url.Parse(app.WebSiteUrl)
		return err == nil && (origin.Scheme == "http" || origin.Scheme == "https") &&
			strings.EqualFold(u.Host, origin.Host) && (u.Scheme == "" || u.Scheme == origin.Scheme)
	}
	var configs []models.UserConfig
	if err := db.Select("panel_json").Where("user_id = ?", id).Limit(2).Find(&configs).Error; err != nil {
		return false
	}
	if len(configs) == 1 {
		var panel map[string]any
		if json.Unmarshal([]byte(configs[0].PanelJson), &panel) == nil {
			wallpaper, _ := panel["backgroundImageSrc"].(string)
			if matches(wallpaper) {
				return true
			}
			footer, _ := panel["footerHtml"].(string)
			if publicFooterReferences(footer, matches) {
				return true
			}
		}
	}
	groups := db.Model(&models.ItemIconGroup{}).Select("id").Where("user_id = ?", id)
	var icons []string
	if err := db.Model(&models.ItemIcon{}).Where("user_id = ? AND item_icon_group_id IN (?)", id, groups).
		Pluck("icon_json", &icons).Error; err != nil {
		return false
	}
	for _, raw := range icons {
		var icon datatype.ItemIconIconInfo
		if json.Unmarshal([]byte(raw), &icon) == nil && icon.ItemType == 2 && matches(icon.Src) {
			return true
		}
	}
	return false
}

// Match actual <img> sources, not free text, hyperlinks or content beyond
// the frontend's UTF-16 display limit.
func publicFooterReferences(footer string, matches func(string) bool) bool {
	footer = strings.TrimSpace(footer)
	if footer == "" {
		return false
	}
	if len(footer) > 16384 {
		units := utf16.Encode([]rune(footer[:min(len(footer), 4*16384)]))
		footer = string(utf16.Decode(units[:min(len(units), 16384)]))
	}
	// A browser's document parser may move an image outside its original
	// parent. Require both a source reference retained by the footer sanitizer
	// and the existing DOM check. Never grant access from inventory counts.
	candidates := footerImageSources(footer)
	if len(candidates) == 0 {
		return false
	}
	doc, err := goquery.NewDocumentFromReader(strings.NewReader(footer))
	if err != nil {
		return false
	}
	for _, img := range doc.Find("img[src]").EachIter() {
		if img.ParentsFiltered("svg, template, object, math, applet, noscript, iframe, script, style").Length() != 0 {
			continue
		}
		src := strings.TrimSpace(img.AttrOr("src", ""))
		if !candidates[src] || len(utf16.Encode([]rune(src))) > 1000 || strings.IndexFunc(src, unicode.IsSpace) >= 0 || strings.ContainsRune(src, '\uFEFF') {
			continue
		}
		local := strings.HasPrefix(src, "/") && !strings.HasPrefix(src, "//")
		scheme, _, absolute := strings.Cut(src, "://")
		web := absolute && (strings.EqualFold(scheme, "http") || strings.EqualFold(scheme, "https"))
		if (local || web) && matches(src) {
			return true
		}
	}
	return false
}

// Keep this subset aligned with SKIP_CONTENT_TAGS and NAMED_ENTITIES in
// src/utils/panel/footerHtml.ts. HTML understands more named entities than
// the application. Preserve unknown ones as literal text for this comparison.
var footerNamedEntity = regexp.MustCompile(`&[A-Za-z][A-Za-z0-9]*;?`)

func footerImageSources(footer string) map[string]bool {
	source := footerNamedEntity.ReplaceAllStringFunc(footer, func(entity string) string {
		switch strings.ToLower(strings.TrimSuffix(entity[1:], ";")) {
		case "amp", "lt", "gt", "quot", "apos", "nbsp", "copy", "reg", "trade", "middot", "bull", "ndash", "mdash":
			return entity
		default:
			return "&amp;" + entity[1:]
		}
	})
	visible := make(map[string]bool)
	tokens := html.NewTokenizer(strings.NewReader(source))
	skipped, depth := "", 0
	for {
		kind := tokens.Next()
		if kind == html.ErrorToken {
			return visible
		}
		if kind != html.StartTagToken && kind != html.EndTagToken && kind != html.SelfClosingTagToken {
			continue
		}
		tag := tokens.Token()
		if skipped != "" {
			if tag.Data == skipped {
				switch kind {
				case html.StartTagToken:
					depth++
				case html.EndTagToken:
					depth--
					if depth == 0 {
						skipped = ""
					}
				}
			}
			continue
		}
		if kind == html.EndTagToken {
			continue
		}
		switch tag.Data {
		case "script", "style", "iframe", "object", "embed", "applet", "noscript", "template", "textarea", "title", "xmp", "svg", "math", "head":
			if kind == html.StartTagToken {
				skipped, depth = tag.Data, 1
			}
		case "img":
			for _, attr := range tag.Attr {
				if attr.Key == "src" {
					visible[strings.TrimSpace(attr.Val)] = true
					break
				}
			}
		}
	}
}
