//go:build !windows

package services

import (
	"os/exec"
	"path/filepath"
	"runtime"
)

func openDirCmd(dir string) *exec.Cmd {
	clean := filepath.Clean(dir)
	if runtime.GOOS == "darwin" {
		return exec.Command("open", "--", clean)
	}
	return exec.Command("xdg-open", clean)
}

func revealPathCmd(path string) *exec.Cmd {
	clean := filepath.Clean(path)
	if runtime.GOOS == "darwin" {
		return exec.Command("open", "-R", "--", clean)
	}
	return exec.Command("xdg-open", filepath.Dir(clean))
}
