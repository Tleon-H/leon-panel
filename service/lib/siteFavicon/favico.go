package siteFavicon

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"leon-panel/lib/cmn"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	defaultUserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
	defaultTimeout   = 10 * time.Second
	maxHTMLBytes     = 2 * 1024 * 1024
)

type SavedFavicon struct {
	FilePath string
	Ext      string
	Source   string
	Host     string
}

func newHTTPClient() *http.Client {
	return newScopedHTTPClient(httpClientOptions{timeout: defaultTimeout})
}

func IsHTTPURL(raw string) bool {
	httpPattern := `^(http://|https://|//)`
	match, err := regexp.MatchString(httpPattern, raw)
	if err != nil {
		return false
	}
	return match
}

// NormalizeSiteURL cleans user input and ensures an http/https scheme.
func NormalizeSiteURL(raw string) (*url.URL, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, errors.New("网址不能为空")
	}
	lower := strings.ToLower(trimmed)
	if strings.HasPrefix(lower, "javascript:") || strings.HasPrefix(lower, "data:") || strings.HasPrefix(lower, "file:") {
		return nil, errors.New("仅支持 http 或 https 网址")
	}
	if !strings.HasPrefix(lower, "http://") && !strings.HasPrefix(lower, "https://") {
		if strings.HasPrefix(trimmed, "//") {
			trimmed = "https:" + trimmed
		} else {
			trimmed = "https://" + trimmed
		}
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return nil, errors.New("网址格式无效")
	}
	return parsed, nil
}

func GetOneFaviconURL(urlStr string) (string, error) {
	candidates, _, err := DiscoverFaviconCandidates(urlStr)
	if err != nil && len(candidates) == 0 {
		return "", err
	}
	if len(candidates) == 0 {
		return "", fmt.Errorf("not found ico")
	}
	return candidates[0], nil
}

// DiscoverFaviconCandidates fetches the page HTML (plus manifest and msapplication-TileImage)
// to extract ranked icon URLs and appends standard origin fallback icon paths.
func DiscoverFaviconCandidates(rawURL string) ([]string, *url.URL, error) {
	parsed, err := NormalizeSiteURL(rawURL)
	if err != nil {
		return nil, nil, err
	}
	client := newHTTPClient()
	meta := discoverSiteMetadata(context.Background(), client, rawURL, parsed, defaultMaxIconBytes)
	result := make([]string, 0, len(meta.refs))
	for _, ref := range meta.refs {
		result = append(result, ref.url)
	}
	return result, meta.pageURL, meta.fetchErr
}

func resolveIconHref(baseURL *url.URL, href string) string {
	trimmed := strings.TrimSpace(href)
	if trimmed == "" {
		return ""
	}
	if strings.HasPrefix(strings.ToLower(trimmed), "data:image/") {
		return trimmed
	}
	if strings.HasPrefix(trimmed, "//") {
		scheme := "https"
		if baseURL != nil && baseURL.Scheme != "" {
			scheme = baseURL.Scheme
		}
		return scheme + ":" + trimmed
	}
	ref, err := url.Parse(trimmed)
	if err != nil {
		return ""
	}
	if ref.IsAbs() {
		if ref.Scheme == "http" || ref.Scheme == "https" {
			return ref.String()
		}
		return ""
	}
	if baseURL == nil {
		return ""
	}
	resolved := baseURL.ResolveReference(ref)
	if resolved.Scheme != "http" && resolved.Scheme != "https" {
		return ""
	}
	return resolved.String()
}

func scoreIconLink(rel, typeAttr, sizesAttr, resolvedURL string) int {
	score := 50
	lowerURL := strings.ToLower(resolvedURL)
	if strings.Contains(rel, "apple-touch-icon") {
		score += 20
	} else if strings.Contains(rel, "fluid-icon") {
		score += 18
	} else if rel == "icon" || strings.Contains(rel, "shortcut icon") || strings.Contains(rel, "manifest-icon") {
		score += 15
	}
	if strings.Contains(typeAttr, "svg") || strings.HasSuffix(lowerURL, ".svg") {
		score += 18
	} else if strings.Contains(typeAttr, "webp") || strings.HasSuffix(lowerURL, ".webp") {
		score += 14
	} else if strings.Contains(typeAttr, "png") || strings.HasSuffix(lowerURL, ".png") {
		score += 12
	} else if strings.HasSuffix(lowerURL, ".ico") {
		score += 4
	}
	if sizesAttr == "any" {
		score += 18
	} else if sizesAttr != "" {
		bestPx := 0
		for _, field := range strings.Fields(sizesAttr) {
			parts := strings.Split(field, "x")
			if len(parts) == 2 {
				if px, err := strconv.Atoi(parts[0]); err == nil && px > bestPx {
					bestPx = px
				}
			}
		}
		if bestPx >= 256 {
			score += 22
		} else if bestPx >= 128 {
			score += 16
		} else if bestPx >= 64 {
			score += 10
		} else if bestPx >= 32 {
			score += 5
		}
	}
	return score
}

// FetchAndSaveBestFavicon discovers and probes candidate icons for rawURL, inspects real
// dimensions and SVG safety, picks the highest-quality verified image (never stopping early
// on 16x16/32x32 icons), and saves it into saveDir via cmn.SaveNewImage.
func FetchAndSaveBestFavicon(rawURL, saveDir string, maxSize int64) (*SavedFavicon, error) {
	parsed, err := NormalizeSiteURL(rawURL)
	if err != nil {
		return nil, err
	}
	if maxSize <= 0 {
		maxSize = defaultMaxIconBytes
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	client := newHTTPClient()
	meta := discoverSiteMetadata(ctx, client, rawURL, parsed, maxSize)
	if meta.pageURL == nil {
		return nil, meta.fetchErr
	}
	if len(meta.refs) == 0 {
		if meta.fetchErr != nil {
			return nil, fmt.Errorf("无法访问目标站点: %w", meta.fetchErr)
		}
		return nil, errors.New("未在目标站点找到可用图标")
	}

	toProbe := meta.refs
	if len(toProbe) > maxDiscoverProbeCount {
		toProbe = toProbe[:maxDiscoverProbeCount]
	}
	referer := meta.pageURL.Scheme + "://" + meta.pageURL.Host + "/"
	probed := probeCandidateRefs(ctx, client, toProbe, referer, maxSize)
	ranked := deduplicateAndRankProbed(probed)
	if len(ranked) == 0 {
		if meta.fetchErr != nil {
			return nil, fmt.Errorf("无法访问目标站点且未获取到图标（%v）", meta.fetchErr)
		}
		return nil, errors.New("未获取到有效网站图标")
	}

	best := ranked[0]
	cleanDir := strings.TrimRight(saveDir, "/")
	fileName := cmn.Md5(fmt.Sprintf("%s%d", best.ref.url, time.Now().UnixNano())) + best.icon.Ext
	filePath := cleanDir + "/" + fileName
	if err := cmn.SaveNewImage(filePath, bytes.NewReader(best.icon.Data)); err != nil {
		return nil, fmt.Errorf("保存图标文件失败: %w", err)
	}
	return &SavedFavicon{
		FilePath: filePath,
		Ext:      best.icon.Ext,
		Source:   best.ref.url,
		Host:     meta.pageURL.Host,
	}, nil
}

func fetchCandidateImage(candidateURL, referer string, maxSize int64) ([]byte, string, error) {
	client := newHTTPClient()
	data, ct, err := fetchCandidateImageWithClient(context.Background(), client, candidateURL, referer, maxSize)
	if err != nil {
		return nil, "", err
	}
	icon, err := InspectAndSanitizeIcon(data, ct, candidateURL)
	if err != nil {
		return nil, "", err
	}
	return icon.Data, icon.Ext, nil
}

func fetchCandidateImageWithClient(ctx context.Context, client *http.Client, candidateURL, referer string, maxSize int64) ([]byte, string, error) {
	if strings.HasPrefix(strings.ToLower(candidateURL), "data:image/") {
		return decodeDataImageURI(candidateURL, maxSize)
	}
	if ctx == nil {
		ctx = context.Background()
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, candidateURL, nil)
	if err != nil {
		return nil, "", err
	}
	req.Header.Set("User-Agent", defaultUserAgent)
	req.Header.Set("Accept", "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8")
	if referer != "" {
		req.Header.Set("Referer", referer)
	}

	resp, err := client.Do(req)
	if err != nil {
		return nil, "", err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, "", fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	if resp.ContentLength > maxSize {
		return nil, "", fmt.Errorf("图标文件过大（%d 字节）", resp.ContentLength)
	}

	data, err := io.ReadAll(io.LimitReader(resp.Body, maxSize+1))
	if err != nil {
		return nil, "", err
	}
	if int64(len(data)) > maxSize {
		return nil, "", errors.New("图标文件超过限制大小")
	}
	if len(data) == 0 {
		return nil, "", errors.New("图标内容为空")
	}
	return data, resp.Header.Get("Content-Type"), nil
}

func decodeDataImageURI(dataURI string, maxSize int64) ([]byte, string, error) {
	comma := strings.IndexByte(dataURI, ',')
	if comma <= 5 {
		return nil, "", errors.New("无效的 data URI 图标")
	}
	meta := dataURI[5:comma]
	payload := dataURI[comma+1:]
	isBase64 := strings.Contains(strings.ToLower(meta), ";base64")
	contentType := strings.Split(meta, ";")[0]

	var decoded []byte
	var err error
	if isBase64 {
		decoded, err = base64.StdEncoding.DecodeString(payload)
		if err != nil {
			decoded, err = base64.RawStdEncoding.DecodeString(payload)
		}
	} else {
		unescaped, uErr := url.PathUnescape(payload)
		if uErr != nil {
			unescaped = payload
		}
		decoded = []byte(unescaped)
	}
	if err != nil || len(decoded) == 0 {
		return nil, "", errors.New("解码 data URI 图标失败")
	}
	if int64(len(decoded)) > maxSize {
		return nil, "", errors.New("图标文件超过限制大小")
	}
	return decoded, contentType, nil
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

// 获取远程文件的大小（保留兼容导出函数）
func GetRemoteFileSize(rawURL string) (int64, error) {
	client := newHTTPClient()
	req, err := http.NewRequest(http.MethodHead, rawURL, nil)
	if err != nil {
		return 0, err
	}
	req.Header.Set("User-Agent", defaultUserAgent)
	resp, err := client.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return 0, fmt.Errorf("HTTP request failed, status code: %d", resp.StatusCode)
	}
	return resp.ContentLength, nil
}

// 下载图片（保留兼容导出函数，改为单次带 UA 的 GET 并安全限流，不依赖 HEAD）
func DownloadImage(rawURL, savePath string, maxSize int64) (*os.File, error) {
	data, ext, err := fetchCandidateImage(rawURL, "", maxSize)
	if err != nil {
		return nil, err
	}
	cleanDir := strings.TrimRight(savePath, "/")
	if err := os.MkdirAll(cleanDir, os.ModePerm); err != nil {
		return nil, err
	}
	fileName := cmn.Md5(fmt.Sprintf("%s%d", rawURL, time.Now().UnixNano())) + ext
	destination := cleanDir + "/" + fileName

	file, err := os.Create(destination)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	if _, err := file.Write(data); err != nil {
		return nil, err
	}
	return file, nil
}

func GetOneFaviconURLAndUpload(urlStr string) (string, bool) {
	u, err := GetOneFaviconURL(urlStr)
	if err != nil || u == "" {
		return "", false
	}
	return u, true
}
