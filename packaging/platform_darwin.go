package main

import "os/exec"

func openBrowser(url string) error { return exec.Command("/usr/bin/open", url).Run() }
func showError(message string) {
	exec.Command("/usr/bin/osascript", "-e", "on run argv", "-e", "display alert \"穹音 3D 乐器工坊\" message (item 1 of argv) as critical", "-e", "end run", message).Run()
}
