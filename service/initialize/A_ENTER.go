package initialize

import (
	"flag"
	"fmt"
	"leon-panel/global"
	"leon-panel/initialize/cUserToken"
	"leon-panel/initialize/config"
	"leon-panel/initialize/database"
	"leon-panel/initialize/lang"
	"leon-panel/initialize/other"
	"leon-panel/initialize/redis"
	"leon-panel/initialize/runlog"
	"leon-panel/initialize/systemSettingCache"
	"leon-panel/initialize/userToken"
	"leon-panel/lib/cmn"
	"leon-panel/lib/restoreguard"
	"leon-panel/lib/sessionguard"
	"leon-panel/models"
	"leon-panel/structs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"log"

	"github.com/gin-gonic/gin"
)

var DB_DRIVER = database.SQLITE

// var RUNCODE = "debug"
// var ISDOCER = "" // 是否为docker模式

func InitApp() error {
	Logo()
	gin.SetMode(global.RUNCODE) // GIN 运行模式

	// 日志
	if logger, err := runlog.InitRunlog(global.RUNCODE, "running.log"); err != nil {
		log.Panicln("Log initialization error", err)
		panic(err)
	} else {
		global.Logger = logger
	}

	// 命令行运行
	if err := restoreguard.Register("conf"); err != nil {
		return err
	}
	CommandRun()

	// 配置初始化
	{
		if config, err := config.ConfigInit(); err != nil {
			global.Logger.Errorln("Configuration initialization error", err)
			return err
		} else {
			global.Config = config
		}
	}

	// 多语言初始化
	lang.LangInit("zh-cn") // en-us

	if err := DatabaseConnect(); err != nil {
		return err
	}
	if err := database.NotFoundAndCreateUser(global.Db); err != nil {
		return err
	}

	// Redis 连接
	{
		// 判断是否有使用redis的驱动，没有将不连接
		cacheDrive := global.Config.GetValueString("base", "cache_drive")
		queueDrive := global.Config.GetValueString("base", "queue_drive")
		if cacheDrive == "redis" || queueDrive == "redis" {
			redisConfig := structs.IniConfigRedis{}
			global.Config.GetSection("redis", &redisConfig)
			rdb, err := redis.InitRedis(redis.Options{
				Addr:     redisConfig.Address,
				Password: redisConfig.Password,
				DB:       redisConfig.Db,
			})

			if err != nil {
				log.Panicln("Redis initialization error", err)
				panic(err)
				// return err
			}
			global.RedisDb = rdb
		}
	}

	// 初始化用户token
	global.UserToken = userToken.InitUserToken()
	global.CUserToken = cUserToken.InitCUserToken()
	{
		skipRotation := strings.EqualFold(
			strings.TrimSpace(global.Config.GetValueString("base", sessionguard.ConfigDisableStartupSessionRotation)),
			"true",
		) || strings.TrimSpace(global.Config.GetValueString("base", sessionguard.ConfigDisableStartupSessionRotation)) == "1"
		if _, err := sessionguard.EnsureLegacySessionRotation(global.Db, global.UserToken, global.CUserToken, skipRotation); err != nil {
			global.Logger.Errorln("Legacy session rotation error", err)
			return err
		}
	}
	if err := models.PruneExpiredUserSessions(global.Db, time.Now()); err != nil {
		global.Logger.Warnln("Prune expired user sessions error", err)
	}
	if global.CUserToken != nil && global.CUserToken.IsShared() {
		sessionguard.StartBootLiveness(global.CUserToken, 0, 0)
	}

	// 其他的初始化
	global.VerifyCodeCachePool = other.InitVerifyCodeCachePool()
	global.SystemSetting = systemSettingCache.InItSystemSettingCache()
	global.SystemMonitor = global.NewCache[interface{}](5*time.Hour, -1, "systemMonitorCache")

	return nil
}

func DatabaseConnect() error {
	// 数据库连接 - 开始
	var dbClientInfo database.DbClient
	databaseDrive := global.Config.GetValueStringOrDefault("base", "database_drive")
	if databaseDrive == database.MYSQL {
		dbClientInfo = &database.MySQLConfig{
			Username:    global.Config.GetValueStringOrDefault("mysql", "username"),
			Password:    global.Config.GetValueStringOrDefault("mysql", "password"),
			Host:        global.Config.GetValueStringOrDefault("mysql", "host"),
			Port:        global.Config.GetValueStringOrDefault("mysql", "port"),
			Database:    global.Config.GetValueStringOrDefault("mysql", "db_name"),
			WaitTimeout: global.Config.GetValueInt("mysql", "wait_timeout"),
		}
	} else {
		if err := restoreguard.Register("conf", "web",
			restoreguard.Parent(global.Config.GetValueStringOrDefault("base", "source_path")),
			restoreguard.Parent(global.Config.GetValueStringOrDefault("sqlite", "file_path"))); err != nil {
			return err
		}
		dbClientInfo = &database.SQLiteConfig{
			Filename: global.Config.GetValueStringOrDefault("sqlite", "file_path"),
		}
	}

	db, err := database.DbInit(dbClientInfo)
	if err != nil {
		return err
	}
	global.Db = db
	models.Db = global.Db
	if databaseDrive != database.MYSQL {
		// SQLite may have just created the database directory.
		if err := restoreguard.Register(restoreguard.Parent(global.Config.GetValueStringOrDefault("sqlite", "file_path"))); err != nil {
			return err
		}
	}
	return database.CreateDatabase(databaseDrive, global.Db)
}

func generateConfigFiles(confDir string) error {
	if err := cmn.AssetsTakeFileToPath("conf.example.ini", filepath.Join(confDir, "conf.example.ini")); err != nil {
		return err
	}
	if err := cmn.AssetsTakeFileToPath("conf.example.ini", filepath.Join(confDir, "conf.ini")); err != nil {
		return err
	}
	return nil
}

// 命令行运行
func CommandRun() {
	var (
		cfg bool
		pwd bool
	)

	flag.BoolVar(&cfg, "config", false, "Generate configuration file")
	flag.BoolVar(&pwd, "password-reset", false, "Issue a one-time setup code for the first active administrator")

	flag.Parse()

	if cfg {
		// 生成配置文件
		fmt.Println("Generating configuration file")
		if err := generateConfigFiles("conf"); err != nil {
			fmt.Fprintln(os.Stderr, "Failed to generate configuration file:", err)
			os.Exit(1)
		}
		fmt.Println("The configuration file has been created  conf/conf.ini ", "Please modify according to your own needs")
		os.Exit(0) // 务必退出
	} else if pwd {
		cfg, err := config.ConfigInit()
		if err == nil {
			global.Config = cfg
			err = DatabaseConnect()
		}
		if err == nil {
			err = database.ResetAdmin(global.Db)
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, "Administrator reset failed. Check for an active restore, the database, active administrator and conf/admin-setup permissions.")
			os.Exit(1)
		}
		os.Exit(0)
	}
}

func Logo() {
	fmt.Println("Leon Panel")
	fmt.Println("")

	versionInfo := cmn.GetSysVersionInfo()
	fmt.Println("Version:", versionInfo.Version)
	fmt.Println("Repository:", "https://github.com/Tleon-H/leon-panel")
}
