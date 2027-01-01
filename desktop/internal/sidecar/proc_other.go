//go:build !windows

package sidecar

import "os/exec"

func configureCmd(cmd *exec.Cmd) {}
