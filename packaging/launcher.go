// QuYin desktop: serve only bundled resources on the loopback interface.
// The browser retains its own user library. There are no upload or write APIs.
package main

import (
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"time"
)

const addr = "127.0.0.1:19010"
const base = "http://" + addr
const marker = "QuYin-workshop-desktop-v10"

func active() bool {
	c := http.Client{Timeout: 750 * time.Millisecond, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := c.Get(base + "/api/desktop/ping")
	if err != nil {
		return false
	}
	defer res.Body.Close()
	b, err := io.ReadAll(io.LimitReader(res.Body, 128))
	return err == nil && res.StatusCode == 200 && string(b) == marker
}

func serve(path string) error {
	ln, err := net.Listen("tcp4", addr)
	if err != nil {
		return err
	}
	defer ln.Close()
	for ext, kind := range map[string]string{".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".glb": "model/gltf-binary", ".mid": "audio/midi", ".mp3": "audio/mpeg", ".webmanifest": "application/manifest+json", ".onnx": "application/octet-stream", ".bin": "application/octet-stream"} {
		if err := mime.AddExtensionType(ext, kind); err != nil {
			return err
		}
	}
	files := http.FileServer(http.Dir(path))
	var last atomic.Int64
	last.Store(time.Now().Unix())
	s := &http.Server{ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 60 * time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != addr || (r.Method != "GET" && r.Method != "HEAD") || (r.Header.Get("Origin") != "" && r.Header.Get("Origin") != base) {
			http.Error(w, "Not available", 403)
			return
		}
		last.Store(time.Now().Unix())
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
		switch r.URL.Path {
		case "/api/desktop/ping":
			w.Header().Set("Cache-Control", "no-store")
			io.WriteString(w, marker)
		case "/api/transcribe/capabilities":
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, "{\"available\":false,\"engines\":[]}")
		default:
			files.ServeHTTP(w, r)
		}
	})}
	go func() {
		for {
			time.Sleep(30 * time.Second)
			if time.Now().Unix()-last.Load() > 300 {
				s.Close()
				return
			}
		}
	}()
	err = s.Serve(ln)
	if err == http.ErrServerClosed {
		return nil
	}
	return err
}

func run() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	path := filepath.Join(filepath.Dir(exe), "site")
	if runtime.GOOS == "darwin" {
		path = filepath.Join(filepath.Dir(exe), "..", "Resources", "site")
	}
	if _, err = os.Stat(filepath.Join(path, "index.html")); err != nil {
		return err
	}
	if len(os.Args) > 1 && os.Args[1] == "--serve" {
		return serve(path)
	}
	if !active() {
		job := exec.Command(exe, "--serve")
		if err := job.Start(); err != nil {
			return err
		}
		ready := make(chan error, 1)
		go func() { ready <- job.Wait() }()
		for i := 0; i < 50 && !active(); i++ {
			select {
			case <-ready:
				i = 50
			case <-time.After(100 * time.Millisecond):
			}
		}
		if !active() {
			return fmt.Errorf("本机端口 19010 无法使用，请关闭占用该端口的程序后重新打开穹音。")
		}
	}
	return openBrowser(base + "/")
}

func main() {
	if err := run(); err != nil {
		if len(os.Args) < 2 || os.Args[1] != "--serve" {
			showError("穹音启动失败。请检查安装文件或使用在线版。\n" + err.Error())
		}
		os.Exit(1)
	}
}
