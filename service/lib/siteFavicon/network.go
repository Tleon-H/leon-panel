package siteFavicon

import (
	"context"
	"crypto/tls"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"time"
)

var (
	cgnatPrefix = netip.MustParsePrefix("100.64.0.0/10")

	privateHostSuffixes = []string{
		".localhost",
		".local",
		".lan",
		".home",
		".home.arpa",
		".internal",
		".localdomain",
	}

	nonPublicHostSuffixes = []string{
		".localhost",
		".local",
		".lan",
		".internal",
		".home",
		".home.arpa",
		".arpa",
		".localdomain",
		".intranet",
		".corp",
		".private",
		".localnet",
		".test",
		".invalid",
		".example",
		".onion",
	}
)

// IsPrivateOrLocalIP returns true strictly for loopback, RFC1918 / IPv6 ULA,
// link-local unicast, and RFC6598 CGNAT (100.64.0.0/10) addresses.
func IsPrivateOrLocalIP(ip net.IP) bool {
	if ip == nil {
		return false
	}
	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return false
	}
	addr = addr.Unmap()
	return addr.IsLoopback() || addr.IsPrivate() || addr.IsLinkLocalUnicast() || cgnatPrefix.Contains(addr)
}

// IsPrivateOrLocalHostName checks whether a hostname string is eligible as a LAN/private target
// (combined with actual resolved IP checks at dial time).
func IsPrivateOrLocalHostName(host string) bool {
	h := normalizeHost(host)
	if h == "" {
		return false
	}
	if ip := net.ParseIP(h); ip != nil {
		return IsPrivateOrLocalIP(ip)
	}
	if h == "localhost" {
		return true
	}
	if !strings.Contains(h, ".") {
		return true
	}
	for _, suffix := range privateHostSuffixes {
		if strings.HasSuffix(h, suffix) {
			return true
		}
	}
	return false
}

// IsStrictlyPublicDomain returns true only when host is a syntactically valid multi-label
// public DNS domain name — never an IP literal, localhost, single-label name, or private/reserved suffix.
func IsStrictlyPublicDomain(host string) bool {
	h := normalizeHost(host)
	if h == "" || len(h) > 253 {
		return false
	}
	if net.ParseIP(h) != nil {
		return false
	}
	if h == "localhost" || !strings.Contains(h, ".") {
		return false
	}
	for _, suffix := range nonPublicHostSuffixes {
		if strings.HasSuffix(h, suffix) {
			return false
		}
	}
	labels := strings.Split(h, ".")
	if len(labels) < 2 {
		return false
	}
	for _, label := range labels {
		if len(label) == 0 || len(label) > 63 {
			return false
		}
		if label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for i := 0; i < len(label); i++ {
			ch := label[i]
			isLower := ch >= 'a' && ch <= 'z'
			isDigit := ch >= '0' && ch <= '9'
			if !isLower && !isDigit && ch != '-' {
				return false
			}
		}
	}
	tld := labels[len(labels)-1]
	if strings.HasPrefix(tld, "xn--") {
		return len(tld) >= 6
	}
	if len(tld) < 2 {
		return false
	}
	for i := 0; i < len(tld); i++ {
		if tld[i] < 'a' || tld[i] > 'z' {
			return false
		}
	}
	return true
}

func normalizeHost(host string) string {
	trimmed := strings.TrimSpace(strings.ToLower(host))
	trimmed = strings.TrimPrefix(trimmed, "[")
	trimmed = strings.TrimSuffix(trimmed, "]")
	trimmed = strings.TrimRight(trimmed, ".")
	return trimmed
}

type httpClientOptions struct {
	timeout          time.Duration
	allowInsecureTLS bool
	lookupIP         func(ctx context.Context, host string) ([]net.IP, error)
	dialRaw          func(ctx context.Context, network, addr string) (net.Conn, error)
	baseTLSConfig    *tls.Config
}

func newScopedHTTPClient(opts httpClientOptions) *http.Client {
	timeout := opts.timeout
	if timeout <= 0 {
		timeout = defaultTimeout
	}
	lookup := opts.lookupIP
	if lookup == nil {
		lookup = func(ctx context.Context, host string) ([]net.IP, error) {
			return net.DefaultResolver.LookupIP(ctx, "ip", host)
		}
	}
	dialer := &net.Dialer{Timeout: 5 * time.Second, KeepAlive: 15 * time.Second}
	dialRaw := opts.dialRaw
	if dialRaw == nil {
		dialRaw = dialer.DialContext
	}

	resolvePinned := func(ctx context.Context, host string) ([]net.IP, error) {
		norm := normalizeHost(host)
		if norm == "" {
			return nil, errors.New("empty host")
		}
		if ip := net.ParseIP(norm); ip != nil {
			return []net.IP{ip}, nil
		}
		ips, err := lookup(ctx, norm)
		if err != nil {
			return nil, err
		}
		if len(ips) == 0 {
			return nil, errors.New("no IP addresses resolved")
		}
		return ips, nil
	}

	dialContext := func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, err
		}
		ips, err := resolvePinned(ctx, host)
		if err != nil {
			return nil, err
		}
		var lastErr error
		for _, ip := range ips {
			conn, err := dialRaw(ctx, network, net.JoinHostPort(ip.String(), port))
			if err == nil {
				return conn, nil
			}
			lastErr = err
		}
		return nil, lastErr
	}

	dialTLSContext := func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, err
		}
		ips, err := resolvePinned(ctx, host)
		if err != nil {
			return nil, err
		}
		allPrivate := len(ips) > 0
		for _, ip := range ips {
			if !IsPrivateOrLocalIP(ip) {
				allPrivate = false
				break
			}
		}
		skipVerify := opts.allowInsecureTLS && IsPrivateOrLocalHostName(host) && allPrivate

		var rawConn net.Conn
		var lastErr error
		for _, ip := range ips {
			// Pin the exact resolved IP checked above to prevent DNS rebinding TOCTOU.
			conn, err := dialRaw(ctx, network, net.JoinHostPort(ip.String(), port))
			if err == nil {
				rawConn = conn
				break
			}
			lastErr = err
		}
		if rawConn == nil {
			return nil, lastErr
		}

		var tlsCfg *tls.Config
		if opts.baseTLSConfig != nil {
			tlsCfg = opts.baseTLSConfig.Clone()
		} else {
			tlsCfg = &tls.Config{}
		}
		tlsCfg.ServerName = normalizeHost(host)
		tlsCfg.InsecureSkipVerify = skipVerify
		if tlsCfg.MinVersion == 0 {
			tlsCfg.MinVersion = tls.VersionTLS12
		}

		tlsConn := tls.Client(rawConn, tlsCfg)
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			_ = rawConn.Close()
			return nil, err
		}
		return tlsConn, nil
	}

	transport := &http.Transport{
		Proxy:                 nil,
		DialContext:           dialContext,
		DialTLSContext:        dialTLSContext,
		ForceAttemptHTTP2:     false,
		MaxIdleConns:          16,
		IdleConnTimeout:       30 * time.Second,
		TLSHandshakeTimeout:   5 * time.Second,
		ResponseHeaderTimeout: timeout,
		ExpectContinueTimeout: 1 * time.Second,
	}

	return &http.Client{
		Timeout:   timeout,
		Transport: transport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 5 {
				return errors.New("too many redirects")
			}
			scheme := strings.ToLower(req.URL.Scheme)
			if scheme != "http" && scheme != "https" {
				return errors.New("unsupported redirect scheme")
			}
			return nil
		},
	}
}
