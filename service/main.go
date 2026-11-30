package main

import (
	"leon-panel/global"
	"leon-panel/initialize"
	"leon-panel/lib/sessionguard"
	"leon-panel/router"
	"log"
	"os"
	"os/signal"
	"syscall"
)

func main() {
	err := initialize.InitApp()
	if err != nil {
		log.Println("初始化错误:", err.Error())
		panic(err)
	}
	defer sessionguard.StopBootLiveness()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	go func() {
		<-sigCh
		sessionguard.StopBootLiveness()
		os.Exit(0)
	}()

	httpPort := global.Config.GetValueStringOrDefault("base", "http_port")

	if err := router.InitRouters(":" + httpPort); err != nil {
		panic(err)
	}
}
