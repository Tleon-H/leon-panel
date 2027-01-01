package main

import (
	"context"
	"errors"
	"leon-panel/global"
	"leon-panel/initialize"
	"leon-panel/lib/restoreguard"
	"leon-panel/lib/sessionguard"
	"leon-panel/router"
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"
)

func main() {
	err := initialize.InitApp()
	if err != nil {
		if errors.Is(err, restoreguard.ErrBusy) {
			log.Print("Backup restore is active. Startup or administrator reset was not performed. Retry after the restore finishes.")
			os.Exit(1)
		}
		log.Println("初始化错误:", err.Error())
		panic(err)
	}
	defer sessionguard.StopBootLiveness()

	handleTermination()

	httpPort := global.Config.GetValueStringOrDefault("base", "http_port")
	if err := router.InitRouters(":" + httpPort); err != nil {
		panic(err)
	}
}

func handleTermination() {
	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	go func() {
		<-sigCh
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
		defer cancel()
		if err := restoreguard.Shutdown(ctx); err != nil {
			log.Print("Restore has not finished. Inspect private recovery files before resuming service.")
			os.Exit(1)
		}
		sessionguard.StopBootLiveness()
		os.Exit(0)
	}()
}
