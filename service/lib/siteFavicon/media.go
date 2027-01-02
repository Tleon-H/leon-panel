package siteFavicon

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"mime"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	QualityVector   = "vector"
	QualityHD       = "hd"
	QualityStandard = "standard"
	QualityLow      = "low"
)

var (
	ErrUnsafeSVG    = errors.New("SVG 包含不安全内容，已拒绝")
	ErrInvalidImage = errors.New("返回内容不是有效图片格式")
)

type InspectedIcon struct {
	Data     []byte
	Ext      string
	Format   string
	MIMEType string
	Width    int
	Height   int
	IsVector bool
	Quality  string
	SHA256   string
}

var dangerousSVGElements = map[string]struct{}{
	"script":        {},
	"foreignobject": {},
	"iframe":        {},
	"object":        {},
	"embed":         {},
	"applet":        {},
	"audio":         {},
	"video":         {},
	"canvas":        {},
	"frame":         {},
	"frameset":      {},
	"meta":          {},
	"base":          {},
	"link":          {},
	"form":          {},
	"input":         {},
	"button":        {},
	"textarea":      {},
	"select":        {},
	"handler":       {},
	"listener":      {},
}

var svgAnimationElements = map[string]struct{}{
	"animate":          {},
	"animatemotion":    {},
	"animatetransform": {},
	"set":              {},
}

var svgURIAttrs = map[string]struct{}{
	"href":       {},
	"src":        {},
	"action":     {},
	"formaction": {},
	"data":       {},
	"poster":     {},
	"background": {},
	"from":       {},
	"to":         {},
	"values":     {},
	"by":         {},
}

var (
	cssURLPattern   = regexp.MustCompile(`(?is)url\s*\(([^)]*)\)`)
	safeRasterData  = regexp.MustCompile(`(?i)^data:image/(?:png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=\s]+$`)
	doctypeInternal = regexp.MustCompile(`(?is)<!doctype\b[^>]*\[`)
	entityDecl      = regexp.MustCompile(`(?is)<!entity\b`)
	svgNumberPrefix = regexp.MustCompile(`^\s*([0-9]+(?:\.[0-9]+)?)`)
)

// InspectAndSanitizeIcon verifies image bytes by magic header/XML parsing, measures true
// pixel dimensions (PNG/JPEG/GIF/WebP/ICO), strictly validates SVG safety, computes SHA-256,
// and classifies quality tier (vector | hd | standard | low).
func InspectAndSanitizeIcon(data []byte, contentTypeHeader, rawURL string) (*InspectedIcon, error) {
	if len(data) == 0 {
		return nil, ErrInvalidImage
	}

	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 {
		return nil, ErrInvalidImage
	}

	lowerHead := strings.ToLower(string(trimmed[:minInt(len(trimmed), 256)]))
	if strings.HasPrefix(lowerHead, "<!doctype html") ||
		strings.HasPrefix(lowerHead, "<html") ||
		strings.Contains(lowerHead, "<head>") ||
		strings.Contains(lowerHead, "<body") {
		return nil, ErrInvalidImage
	}

	ext, format, mimeType, matchedMagic := detectImageFormat(data, trimmed, lowerHead, contentTypeHeader, rawURL)
	if ext == "" {
		return nil, ErrInvalidImage
	}

	out := &InspectedIcon{
		Data:     data,
		Ext:      ext,
		Format:   format,
		MIMEType: mimeType,
	}

	switch format {
	case "svg":
		clean, w, h, err := ValidateAndSanitizeSVG(data)
		if err != nil {
			return nil, err
		}
		out.Data = clean
		out.Width = w
		out.Height = h
		out.IsVector = true
	case "png", "jpg", "gif":
		cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
		if err != nil {
			if matchedMagic {
				return nil, ErrInvalidImage
			}
		} else {
			out.Width = cfg.Width
			out.Height = cfg.Height
		}
	case "webp":
		w, h, ok := parseWebPDimensions(data)
		if !ok && matchedMagic {
			return nil, ErrInvalidImage
		}
		if ok {
			out.Width = w
			out.Height = h
		}
	case "ico":
		w, h, ok := parseICODimensions(data)
		if !ok && matchedMagic {
			return nil, ErrInvalidImage
		}
		if ok {
			out.Width = w
			out.Height = h
		}
	}

	sum := sha256.Sum256(out.Data)
	out.SHA256 = hex.EncodeToString(sum[:])
	out.Quality = classifyIconQuality(out.IsVector, out.Width, out.Height)
	return out, nil
}

func detectImageFormat(data, trimmed []byte, lowerHead, contentTypeHeader, rawURL string) (ext, format, mimeType string, matchedMagic bool) {
	if len(data) >= 8 && bytes.Equal(data[:8], []byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a}) {
		return ".png", "png", "image/png", true
	}
	if len(data) >= 3 && data[0] == 0xff && data[1] == 0xd8 && data[2] == 0xff {
		return ".jpg", "jpg", "image/jpeg", true
	}
	if len(data) >= 6 && (bytes.HasPrefix(data, []byte("GIF87a")) || bytes.HasPrefix(data, []byte("GIF89a"))) {
		return ".gif", "gif", "image/gif", true
	}
	if len(data) >= 12 && bytes.Equal(data[:4], []byte("RIFF")) && bytes.Equal(data[8:12], []byte("WEBP")) {
		return ".webp", "webp", "image/webp", true
	}
	if len(data) >= 4 && data[0] == 0x00 && data[1] == 0x00 && (data[2] == 0x01 || data[2] == 0x02) && data[3] == 0x00 {
		return ".ico", "ico", "image/x-icon", true
	}
	// Check SVG XML markers (also catch <!DOCTYPE svg or <?xml ... <svg further down within head)
	if strings.Contains(lowerHead, "<svg") || strings.Contains(lowerHead, "<!doctype svg") {
		return ".svg", "svg", "image/svg+xml", true
	}
	if len(trimmed) > 0 && trimmed[0] == '<' && bytes.Contains(bytes.ToLower(trimmed[:minInt(len(trimmed), 1024)]), []byte("<svg")) {
		return ".svg", "svg", "image/svg+xml", true
	}

	mediaType, _, _ := mime.ParseMediaType(contentTypeHeader)
	switch strings.ToLower(mediaType) {
	case "image/svg+xml":
		return ".svg", "svg", "image/svg+xml", false
	case "image/png":
		return ".png", "png", "image/png", false
	case "image/jpeg", "image/jpg":
		return ".jpg", "jpg", "image/jpeg", false
	case "image/gif":
		return ".gif", "gif", "image/gif", false
	case "image/webp":
		return ".webp", "webp", "image/webp", false
	case "image/x-icon", "image/vnd.microsoft.icon", "image/ico":
		return ".ico", "ico", "image/x-icon", false
	}

	sniffed := strings.ToLower(http.DetectContentType(data))
	switch sniffed {
	case "image/png":
		return ".png", "png", "image/png", true
	case "image/jpeg":
		return ".jpg", "jpg", "image/jpeg", true
	case "image/gif":
		return ".gif", "gif", "image/gif", true
	case "image/webp":
		return ".webp", "webp", "image/webp", true
	case "image/x-icon":
		return ".ico", "ico", "image/x-icon", true
	}

	if rawURL != "" && !strings.HasPrefix(sniffed, "text/") {
		if u, err := url.Parse(rawURL); err == nil {
			switch strings.ToLower(path.Ext(u.Path)) {
			case ".ico":
				return ".ico", "ico", "image/x-icon", false
			case ".png":
				return ".png", "png", "image/png", false
			case ".jpg", ".jpeg":
				return ".jpg", "jpg", "image/jpeg", false
			case ".gif":
				return ".gif", "gif", "image/gif", false
			case ".webp":
				return ".webp", "webp", "image/webp", false
			case ".svg":
				return ".svg", "svg", "image/svg+xml", false
			}
		}
	}
	return "", "", "", false
}

func classifyIconQuality(isVector bool, width, height int) string {
	if isVector {
		return QualityVector
	}
	maxDim := width
	if height > maxDim {
		maxDim = height
	}
	if maxDim >= 128 {
		return QualityHD
	}
	if maxDim >= 64 {
		return QualityStandard
	}
	return QualityLow
}

// BuildPreviewDataURI builds an opaque data: URI safe for <img> previews.
func BuildPreviewDataURI(icon *InspectedIcon) string {
	if icon == nil || len(icon.Data) == 0 || icon.MIMEType == "" {
		return ""
	}
	return "data:" + icon.MIMEType + ";base64," + base64.StdEncoding.EncodeToString(icon.Data)
}

func parseWebPDimensions(data []byte) (int, int, bool) {
	if len(data) < 20 || !bytes.Equal(data[0:4], []byte("RIFF")) || !bytes.Equal(data[8:12], []byte("WEBP")) {
		return 0, 0, false
	}
	chunkType := string(data[12:16])
	switch chunkType {
	case "VP8X":
		if len(data) < 30 {
			return 0, 0, false
		}
		w := int(data[24]) | int(data[25])<<8 | int(data[26])<<16
		h := int(data[27]) | int(data[28])<<8 | int(data[29])<<16
		if w < 0 || h < 0 {
			return 0, 0, false
		}
		return w + 1, h + 1, true
	case "VP8L":
		if len(data) < 25 || data[20] != 0x2f {
			return 0, 0, false
		}
		bits := binary.LittleEndian.Uint32(data[21:25])
		w := int(bits&0x3fff) + 1
		h := int((bits>>14)&0x3fff) + 1
		return w, h, true
	case "VP8 ":
		if len(data) < 30 {
			return 0, 0, false
		}
		if data[23] != 0x9d || data[24] != 0x01 || data[25] != 0x2a {
			return 0, 0, false
		}
		w := int(binary.LittleEndian.Uint16(data[26:28]) & 0x3fff)
		h := int(binary.LittleEndian.Uint16(data[28:30]) & 0x3fff)
		if w <= 0 || h <= 0 {
			return 0, 0, false
		}
		return w, h, true
	default:
		return 0, 0, false
	}
}

func parseICODimensions(data []byte) (int, int, bool) {
	if len(data) < 6 {
		return 0, 0, false
	}
	if data[0] != 0x00 || data[1] != 0x00 || (data[2] != 0x01 && data[2] != 0x02) || data[3] != 0x00 {
		return 0, 0, false
	}
	count := int(binary.LittleEndian.Uint16(data[4:6]))
	if count <= 0 {
		return 0, 0, false
	}
	if count > 64 {
		count = 64
	}
	maxW, maxH := 0, 0
	maxArea := 0
	for i := 0; i < count; i++ {
		off := 6 + i*16
		if off+16 > len(data) {
			break
		}
		w := int(data[off])
		h := int(data[off+1])
		if w == 0 {
			w = 256
		}
		if h == 0 {
			h = 256
		}
		imgSize := binary.LittleEndian.Uint32(data[off+8 : off+12])
		imgOffset := binary.LittleEndian.Uint32(data[off+12 : off+16])
		// Check embedded PNG dimensions to accurately detect frames > 256px (e.g., 512x512).
		if uint64(imgOffset)+uint64(imgSize) <= uint64(len(data)) && imgSize >= 24 {
			blob := data[imgOffset : imgOffset+imgSize]
			if bytes.Equal(blob[:8], []byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a}) {
				if cfg, _, err := image.DecodeConfig(bytes.NewReader(blob)); err == nil && cfg.Width > 0 && cfg.Height > 0 {
					w = cfg.Width
					h = cfg.Height
				}
			}
		}
		area := w * h
		if area > maxArea || (area == maxArea && maxInt(w, h) > maxInt(maxW, maxH)) {
			maxArea = area
			maxW = w
			maxH = h
		}
	}
	if maxW <= 0 || maxH <= 0 {
		return 0, 0, false
	}
	return maxW, maxH, true
}

// ValidateAndSanitizeSVG parses the entire SVG XML stream in strict mode and rejects
// active/unsafe constructs (scripts, event handlers, foreignObject, dangerous URIs/CSS,
// DTD internal subsets/ENTITY declarations, external href/src).
func ValidateAndSanitizeSVG(data []byte) ([]byte, int, int, error) {
	if len(data) == 0 || bytes.IndexByte(data, 0) >= 0 || !utf8.Valid(data) {
		return nil, 0, 0, ErrInvalidImage
	}
	cleaned := bytes.TrimSpace(bytes.TrimPrefix(data, []byte{0xef, 0xbb, 0xbf}))
	if len(cleaned) == 0 {
		return nil, 0, 0, ErrInvalidImage
	}
	if entityDecl.Match(cleaned) || doctypeInternal.Match(cleaned) {
		return nil, 0, 0, ErrUnsafeSVG
	}

	dec := xml.NewDecoder(bytes.NewReader(cleaned))
	dec.Strict = true
	dec.Entity = map[string]string{}

	seenRoot := false
	inStyleDepth := 0
	var width, height int

	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, 0, 0, ErrInvalidImage
		}

		switch t := tok.(type) {
		case xml.Directive:
			if strings.Contains(strings.ToLower(string(t)), "entity") || bytes.ContainsRune(t, '[') {
				return nil, 0, 0, ErrUnsafeSVG
			}
		case xml.StartElement:
			local := strings.ToLower(strings.TrimSpace(t.Name.Local))
			if !seenRoot {
				if local != "svg" {
					return nil, 0, 0, ErrInvalidImage
				}
				seenRoot = true
				width, height = parseSVGDimensions(t.Attr)
			}
			if _, forbidden := dangerousSVGElements[local]; forbidden {
				return nil, 0, 0, ErrUnsafeSVG
			}
			if local == "style" {
				inStyleDepth++
			}
			_, isAnim := svgAnimationElements[local]
			for _, attr := range t.Attr {
				attrSpace := strings.ToLower(strings.TrimSpace(attr.Name.Space))
				attrLocal := strings.ToLower(strings.TrimSpace(attr.Name.Local))
				if attrSpace == "xmlns" || attrLocal == "xmlns" {
					continue
				}
				if strings.HasPrefix(attrLocal, "on") {
					return nil, 0, 0, ErrUnsafeSVG
				}
				if isAnim && attrLocal == "attributename" {
					target := strings.ToLower(stripControlAndSpace(attr.Value))
					if strings.HasPrefix(target, "on") || target == "href" || target == "xlink:href" || target == "src" {
						return nil, 0, 0, ErrUnsafeSVG
					}
				}
				if _, isURI := svgURIAttrs[attrLocal]; isURI {
					if !isSafeSVGURI(attr.Value) {
						return nil, 0, 0, ErrUnsafeSVG
					}
				}
				if attrLocal == "style" {
					if !isSafeSVGCSS(attr.Value) {
						return nil, 0, 0, ErrUnsafeSVG
					}
				}
			}
		case xml.EndElement:
			local := strings.ToLower(strings.TrimSpace(t.Name.Local))
			if local == "style" && inStyleDepth > 0 {
				inStyleDepth--
			}
		case xml.CharData:
			if inStyleDepth > 0 {
				if !isSafeSVGCSS(string(t)) {
					return nil, 0, 0, ErrUnsafeSVG
				}
			}
		}
	}

	if !seenRoot {
		return nil, 0, 0, ErrInvalidImage
	}
	return cleaned, width, height, nil
}

func stripControlAndSpace(raw string) string {
	var b strings.Builder
	b.Grow(len(raw))
	for i := 0; i < len(raw); i++ {
		ch := raw[i]
		if ch <= 0x20 || ch == 0x7f {
			continue
		}
		b.WriteByte(ch)
	}
	return b.String()
}

func isSafeSVGURI(raw string) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return true
	}
	norm := strings.ToLower(stripControlAndSpace(trimmed))
	if strings.HasPrefix(norm, "#") {
		return true
	}
	if strings.HasPrefix(norm, "javascript:") ||
		strings.HasPrefix(norm, "vbscript:") ||
		strings.HasPrefix(norm, "file:") ||
		strings.HasPrefix(norm, "data:text/") ||
		strings.HasPrefix(norm, "data:application/") ||
		strings.HasPrefix(norm, "data:image/svg") {
		return false
	}
	if strings.HasPrefix(norm, "data:") {
		return safeRasterData.MatchString(norm)
	}
	if strings.HasPrefix(norm, "http://") || strings.HasPrefix(norm, "https://") || strings.HasPrefix(norm, "//") {
		return false
	}
	if strings.Contains(norm, ":") {
		return false
	}
	return true
}

func isSafeSVGCSS(raw string) bool {
	norm := strings.ToLower(stripControlAndSpace(raw))
	if strings.Contains(norm, "javascript:") ||
		strings.Contains(norm, "vbscript:") ||
		strings.Contains(norm, "expression(") ||
		strings.Contains(norm, "@import") ||
		strings.Contains(norm, "behavior:") ||
		strings.Contains(norm, "-moz-binding") {
		return false
	}
	matches := cssURLPattern.FindAllStringSubmatch(raw, -1)
	for _, m := range matches {
		if len(m) < 2 {
			continue
		}
		target := strings.TrimSpace(m[1])
		target = strings.Trim(target, `"'`)
		if !isSafeSVGURI(target) {
			return false
		}
	}
	return true
}

func parseSVGDimensions(attrs []xml.Attr) (int, int) {
	var rawW, rawH, viewBox string
	for _, attr := range attrs {
		if attr.Name.Space != "" {
			continue
		}
		switch strings.ToLower(attr.Name.Local) {
		case "width":
			rawW = attr.Value
		case "height":
			rawH = attr.Value
		case "viewbox":
			viewBox = attr.Value
		}
	}
	if viewBox != "" {
		parts := strings.FieldsFunc(viewBox, func(r rune) bool {
			return r == ' ' || r == ',' || r == '\t' || r == '\n' || r == '\r'
		})
		if len(parts) == 4 {
			vbW, errW := strconv.ParseFloat(parts[2], 64)
			vbH, errH := strconv.ParseFloat(parts[3], 64)
			if errW == nil && errH == nil && vbW > 0 && vbH > 0 {
				return int(vbW + 0.5), int(vbH + 0.5)
			}
		}
	}
	w := parseSVGDimNumber(rawW)
	h := parseSVGDimNumber(rawH)
	return w, h
}

func parseSVGDimNumber(raw string) int {
	trimmed := strings.TrimSpace(strings.ToLower(raw))
	if trimmed == "" || strings.HasSuffix(trimmed, "%") {
		return 0
	}
	m := svgNumberPrefix.FindStringSubmatch(trimmed)
	if len(m) < 2 {
		return 0
	}
	v, err := strconv.ParseFloat(m[1], 64)
	if err != nil || v <= 0 || v > 16384 {
		return 0
	}
	return int(v + 0.5)
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
