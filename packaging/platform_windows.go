package main

import (
	"fmt"
	"syscall"
	"unsafe"
)

func wide(s string) *uint16 { p, _ := syscall.UTF16PtrFromString(s); return p }
func openBrowser(url string) error {
	open := syscall.NewLazyDLL("shell32.dll").NewProc("ShellExecuteW")
	result, _, _ := open.Call(0, uintptr(unsafe.Pointer(wide("open"))), uintptr(unsafe.Pointer(wide(url))), 0, 0, 1)
	if result <= 32 {
		return fmt.Errorf("请使用浏览器访问 %s", url)
	}
	return nil
}
func showError(message string) {
	syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW").Call(0, uintptr(unsafe.Pointer(wide(message))), uintptr(unsafe.Pointer(wide("穹音 3D 乐器工坊"))), 0x10)
}
