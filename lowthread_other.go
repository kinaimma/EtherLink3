//go:build !windows

package main

func lowThread() func() { return func() {} }
