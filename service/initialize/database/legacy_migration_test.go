package database

import (
	"database/sql"
	"leon-panel/models"
	"path/filepath"
	"testing"

	_ "github.com/mattn/go-sqlite3"
)

// seedRawLegacyV041SQLiteDB builds a realistic pre-PR #11 (v0.4.1 / GORM v1.25.5) SQLite database
// using raw SQL statements (no GORM v1.31 helpers) matching the exact single-line DDL written by v0.4.1.
func seedRawLegacyV041SQLiteDB(t *testing.T, dbPath string, includeGroupIconStyle bool) {
	t.Helper()

	rawDB, err := sql.Open("sqlite3", dbPath)
	if err != nil {
		t.Fatalf("open raw sqlite db failed: %v", err)
	}
	defer rawDB.Close()

	groupDDL := "CREATE TABLE `item_icon_group` (`id` integer PRIMARY KEY AUTOINCREMENT,`created_at` datetime,`updated_at` datetime,`deleted_at` datetime,`icon` text,`title` varchar(50),`description` varchar(1000),`sort` int(11),`user_id` integer,`icon_style` integer,CONSTRAINT `fk_item_icon_group_user` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`));"
	if !includeGroupIconStyle {
		groupDDL = "CREATE TABLE `item_icon_group` (`id` integer PRIMARY KEY AUTOINCREMENT,`created_at` datetime,`updated_at` datetime,`deleted_at` datetime,`icon` text,`title` varchar(50),`description` varchar(1000),`sort` int(11),`user_id` integer,CONSTRAINT `fk_item_icon_group_user` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`));"
	}

	stmts := []string{
		"CREATE TABLE `user` (`id` integer PRIMARY KEY AUTOINCREMENT,`created_at` datetime,`updated_at` datetime,`deleted_at` datetime,`username` varchar(50),`password` varchar(32),`name` varchar(20),`head_image` varchar(200),`status` tinyint(1),`role` int(11),`mail` varchar(50),`referral_code` varchar(10),`token` varchar(32));",
		"CREATE INDEX `idx_user_deleted_at` ON `user`(`deleted_at`);",
		"CREATE INDEX `idx_user_username` ON `user`(`username`);",
		"CREATE INDEX `idx_username_password` ON `user`(`username`,`password`);",
		groupDDL,
		"CREATE INDEX `idx_item_icon_group_deleted_at` ON `item_icon_group`(`deleted_at`);",
		"CREATE TABLE `item_icon` (`id` integer PRIMARY KEY AUTOINCREMENT,`created_at` datetime,`updated_at` datetime,`deleted_at` datetime,`icon_json` varchar(1000),`title` varchar(50),`url` varchar(1000),`lan_url` varchar(1000),`description` varchar(1000),`open_method` tinyint(1),`sort` int(11),`item_icon_group_id` integer,`user_id` integer,CONSTRAINT `fk_item_icon_user` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`));",
		"CREATE INDEX `idx_item_icon_deleted_at` ON `item_icon`(`deleted_at`);",
		"CREATE TABLE `module_config` (`id` integer PRIMARY KEY AUTOINCREMENT,`created_at` datetime,`updated_at` datetime,`deleted_at` datetime,`user_id` integer,`name` varchar(255),`value_json` text);",
		"CREATE INDEX `idx_module_config_deleted_at` ON `module_config`(`deleted_at`);",
		"CREATE INDEX `idx_module_config_user_id` ON `module_config`(`user_id`);",
		"CREATE TABLE `system_setting` (`id` integer PRIMARY KEY AUTOINCREMENT,`config_name` varchar(50),`config_value` text);",
		"CREATE TABLE `user_config` (`user_id` integer,`panel_json` text,`search_engine_json` text);",
		"CREATE INDEX `idx_user_config_user_id` ON `user_config`(`user_id`);",
		"CREATE TABLE `file` (`id` integer PRIMARY KEY AUTOINCREMENT,`created_at` datetime,`updated_at` datetime,`deleted_at` datetime,`src` text,`user_id` integer,`file_name` text,`method` integer,`ext` text,`category` varchar(32) NOT NULL DEFAULT \"uncategorized\",`is_public` numeric NOT NULL DEFAULT false);",
		"CREATE INDEX `idx_file_deleted_at` ON `file`(`deleted_at`);",
		"CREATE INDEX `idx_file_user_id` ON `file`(`user_id`);",
		`INSERT INTO "user" ("id","created_at","updated_at","username","password","name","status","role","mail","token") VALUES
			(1, '2026-11-01 08:00:00', '2026-11-01 08:00:00', 'admin@leon.local', 'hash_admin_v041', 'Admin', 1, 1, 'admin@leon.local', 'legacy_btoken_admin_041'),
			(2, '2026-11-02 09:00:00', '2026-11-02 09:00:00', 'alice@leon.local', 'hash_alice_v041', 'Alice', 1, 2, 'alice@leon.local', 'legacy_btoken_alice_041');`,
		`INSERT INTO "item_icon" ("id","created_at","updated_at","icon_json","title","url","lan_url","description","open_method","sort","item_icon_group_id","user_id") VALUES
			(10, '2026-11-01 08:10:00', '2026-11-01 08:10:00', '{"itemType":1,"src":"/uploads/nas.png"}', 'Synology NAS', 'https://nas.example.com', 'http://192.168.1.10:5000', 'Home storage', 2, 1, 1, 1),
			(11, '2026-11-02 09:10:00', '2026-11-02 09:10:00', '{"itemType":2,"text":"GH"}', 'GitHub', 'https://github.com', '', 'Code host', 2, 2, 2, 2);`,
		`INSERT INTO "module_config" ("id","created_at","updated_at","user_id","name","value_json") VALUES
			(1, '2026-11-01 08:20:00', '2026-11-01 08:20:00', 1, 'module-leonStudioConfig', '{"layoutMode":"dock","themePreset":"bauhaus-grid"}'),
			(2, '2026-11-01 08:25:00', '2026-11-01 08:25:00', 1, 'module-leonStudioCustomCode', '{"css":".card{border-radius:0}","js":""}');`,
		`INSERT INTO "system_setting" ("id","config_name","config_value") VALUES
			(1, 'system_application', '{"webSiteTitle":"Leon Home"}');`,
		`INSERT INTO "user_config" ("user_id","panel_json","search_engine_json") VALUES
			(1, '{"iconStyle":0}', '{"current":"google"}');`,
		`INSERT INTO "file" ("id","created_at","updated_at","src","user_id","file_name","method","ext","category","is_public") VALUES
			(1, '2026-11-01 08:30:00', '2026-11-01 08:30:00', './uploads/2026/11/nas.png', 1, 'nas.png', 1, '.png', 'icon', 0),
			(2, '2026-11-01 08:31:00', '2026-11-01 08:31:00', './uploads/2026/11/grid.svg', 1, 'grid.svg', 1, '.svg', 'wallpaper', 1);`,
	}

	if includeGroupIconStyle {
		stmts = append(stmts, `INSERT INTO "item_icon_group" ("id","created_at","updated_at","icon","title","description","sort","user_id","icon_style") VALUES
			(1, '2026-11-01 08:05:00', '2026-11-01 08:05:00', 'lucide:server', 'HomeLab', 'Core services', 1, 1, NULL),
			(2, '2026-11-02 09:05:00', '2026-11-02 09:05:00', 'lucide:code', 'Dev', 'Tools', 2, 2, 1);`)
	} else {
		stmts = append(stmts, `INSERT INTO "item_icon_group" ("id","created_at","updated_at","icon","title","description","sort","user_id") VALUES
			(1, '2026-11-01 08:05:00', '2026-11-01 08:05:00', 'lucide:server', 'HomeLab', 'Core services', 1, 1),
			(2, '2026-11-02 09:05:00', '2026-11-02 09:05:00', 'lucide:code', 'Dev', 'Tools', 2, 2);`)
	}

	for _, stmt := range stmts {
		if _, err := rawDB.Exec(stmt); err != nil {
			t.Fatalf("seed raw SQLite statement failed: %v\nSQL: %s", err, stmt)
		}
	}
}

func TestLegacyV041SQLiteDatabaseMigratesAndReadsBackIntact(t *testing.T) {
	cases := []struct {
		name                  string
		includeGroupIconStyle bool
		expectGroup2Style     *int
	}{
		{
			name:                  "v0.4.1 schema with icon_style column",
			includeGroupIconStyle: true,
			expectGroup2Style:     intPtr(models.GroupIconStyleIcon),
		},
		{
			name:                  "pre-icon_style legacy schema auto-adds nullable column",
			includeGroupIconStyle: false,
			expectGroup2Style:     nil,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dbPath := filepath.Join(t.TempDir(), "database.db")
			seedRawLegacyV041SQLiteDB(t, dbPath, tc.includeGroupIconStyle)

			db, err := (&SQLiteConfig{Filename: dbPath}).Connect()
			if err != nil {
				t.Fatalf("SQLiteConfig.Connect() failed: %v", err)
			}
			sqlDB, err := db.DB()
			if err != nil {
				t.Fatalf("db.DB() failed: %v", err)
			}
			t.Cleanup(func() { _ = sqlDB.Close() })

			if err := CreateDatabase(SQLITE, db); err != nil {
				t.Fatalf("CreateDatabase(SQLITE) on legacy DB failed: %v", err)
			}
			if err := NotFoundAndCreateUser(db); err != nil {
				t.Fatalf("NotFoundAndCreateUser on seeded legacy DB failed: %v", err)
			}

			var integrity string
			if err := sqlDB.QueryRow("PRAGMA integrity_check").Scan(&integrity); err != nil {
				t.Fatalf("PRAGMA integrity_check failed: %v", err)
			}
			if integrity != "ok" {
				t.Fatalf("PRAGMA integrity_check = %q, want ok", integrity)
			}

			// Verify users preserved without duplicate default admin creation.
			var users []models.User
			if err := db.Order("id ASC").Find(&users).Error; err != nil {
				t.Fatalf("query users failed: %v", err)
			}
			if len(users) != 2 || users[0].Username != "admin@leon.local" || users[0].Token != "legacy_btoken_admin_041" || users[1].Username != "alice@leon.local" {
				t.Fatalf("unexpected users after migration: %+v", users)
			}

			// Verify item_icon_group rows and nullable icon_style preservation.
			var groups []models.ItemIconGroup
			if err := db.Order("id ASC").Find(&groups).Error; err != nil {
				t.Fatalf("query item_icon_group failed: %v", err)
			}
			if len(groups) != 2 || groups[0].Title != "HomeLab" || groups[0].Description != "Core services" || groups[0].Sort != 1 || groups[0].IconStyle != nil {
				t.Fatalf("unexpected group[0] after migration: %+v", groups)
			}
			if groups[1].Title != "Dev" || groups[1].Sort != 2 {
				t.Fatalf("unexpected group[1] fields after migration: %+v", groups[1])
			}
			if tc.expectGroup2Style == nil {
				if groups[1].IconStyle != nil {
					t.Fatalf("expected legacy group[1].IconStyle == nil, got %d", *groups[1].IconStyle)
				}
			} else if groups[1].IconStyle == nil || *groups[1].IconStyle != *tc.expectGroup2Style {
				t.Fatalf("expected group[1].IconStyle == %d, got %v", *tc.expectGroup2Style, groups[1].IconStyle)
			}

			// Verify item_icon rows read back intact.
			var items []models.ItemIcon
			if err := db.Order("id ASC").Find(&items).Error; err != nil {
				t.Fatalf("query item_icon failed: %v", err)
			}
			if len(items) != 2 ||
				items[0].Title != "Synology NAS" ||
				items[0].Url != "https://nas.example.com" ||
				items[0].LanUrl != "http://192.168.1.10:5000" ||
				items[0].Description != "Home storage" ||
				items[0].OpenMethod != 2 ||
				items[0].Sort != 1 ||
				items[0].ItemIconGroupId != 1 ||
				items[0].UserId != 1 ||
				items[1].Title != "GitHub" ||
				items[1].UserId != 2 {
				t.Fatalf("unexpected item_icon rows after migration: %+v", items)
			}

			// Verify module_config JSON decodes via production model helper.
			mc := models.ModuleConfig{}
			studioCfg, err := mc.GetConfigByUserIdAndName(db, 1, "module-leonStudioConfig")
			if err != nil {
				t.Fatalf("GetConfigByUserIdAndName failed: %v", err)
			}
			if studioCfg["layoutMode"] != "dock" || studioCfg["themePreset"] != "bauhaus-grid" {
				t.Fatalf("unexpected studio module_config: %+v", studioCfg)
			}

			// Verify file metadata (category + is_public) and system_setting / user_config rows intact.
			var files []models.File
			if err := db.Order("id ASC").Find(&files).Error; err != nil {
				t.Fatalf("query file failed: %v", err)
			}
			if len(files) != 2 || files[0].Category != models.FileCategoryIcon || files[0].IsPublic || files[1].Category != models.FileCategoryWallpaper || !files[1].IsPublic {
				t.Fatalf("unexpected file rows after migration: %+v", files)
			}

			var settings []models.SystemSetting
			if err := db.Find(&settings).Error; err != nil {
				t.Fatalf("query system_setting failed: %v", err)
			}
			if len(settings) != 1 || settings[0].ConfigName != "system_application" {
				t.Fatalf("unexpected system_setting rows: %+v", settings)
			}

			var ucfgs []models.UserConfig
			if err := db.Find(&ucfgs).Error; err != nil {
				t.Fatalf("query user_config failed: %v", err)
			}
			if len(ucfgs) != 1 || ucfgs[0].UserId != 1 || ucfgs[0].PanelJson != `{"iconStyle":0}` {
				t.Fatalf("unexpected user_config rows: %+v", ucfgs)
			}
		})
	}
}

func intPtr(v int) *int {
	return &v
}
