//go:build windows

package services

import (
	"fmt"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

func openDirCmd(dir string) *exec.Cmd {
	return exec.Command("explorer.exe", filepath.Clean(dir))
}

func revealPathCmd(path string) *exec.Cmd {
	clean := filepath.Clean(path)
	// Strip double quotes to prevent command-line injection when using SysProcAttr.CmdLine.
	safe := strings.ReplaceAll(clean, `"`, "")
	cmd := exec.Command("explorer.exe")
	// Passing `/select,"<path>"` via raw CmdLine preserves commas and spaces in song filenames.
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CmdLine: fmt.Sprintf(`explorer.exe /select,"%s"`, safe),
	}
	return cmd
}
