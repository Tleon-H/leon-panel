package panel

import (
	"errors"
	"fmt"
	"leon-panel/models"
	"os"
	"strings"
	"sync"
	"testing"

	"gorm.io/driver/mysql"
	"gorm.io/gorm"
	"gorm.io/gorm/schema"
)

func openConcurrentAdminMySQL(t *testing.T, dsn string) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(mysql.Open(dsn), &gorm.Config{
		NamingStrategy: schema.NamingStrategy{SingularTable: true},
	})
	if err != nil {
		t.Fatalf("failed to open MySQL test connection: %v", err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatalf("failed to unwrap sql.DB: %v", err)
	}
	sqlDB.SetMaxOpenConns(4)
	t.Cleanup(func() {
		_ = sqlDB.Close()
	})
	return db
}

func resetMySQLAdminTables(t *testing.T, db *gorm.DB) {
	t.Helper()
	for _, model := range []interface{}{
		&models.ItemIcon{},
		&models.ItemIconGroup{},
		&models.ModuleConfig{},
		&models.UserConfig{},
		&models.UserSession{},
		&models.User{},
	} {
		if err := db.Session(&gorm.Session{AllowGlobalUpdate: true}).Unscoped().Delete(model).Error; err != nil {
			t.Fatalf("failed to reset table for %T: %v", model, err)
		}
	}
}

func TestLastActiveAdminProtectionUnderMySQLConcurrency(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("LEON_TEST_MYSQL_DSN"))
	if dsn == "" {
		t.Skip("LEON_TEST_MYSQL_DSN is not set; skipping real MySQL concurrency integration test")
	}

	setupDB := openConcurrentAdminMySQL(t, dsn)
	if err := setupDB.AutoMigrate(
		&models.User{},
		&models.UserSession{},
		&models.ItemIcon{},
		&models.ItemIconGroup{},
		&models.ModuleConfig{},
		&models.UserConfig{},
	); err != nil {
		t.Fatalf("MySQL AutoMigrate failed: %v", err)
	}
	t.Cleanup(func() {
		resetMySQLAdminTables(t, setupDB)
	})

	type opKind string
	const (
		opDisable opKind = "disable"
		opDemote  opKind = "demote"
		opDelete  opKind = "delete"
	)

	execOp := func(db *gorm.DB, kind opKind, u models.User) error {
		switch kind {
		case opDisable:
			_, _, err := updateUserInProtectedTx(db, userUpdateReq{
				ID:       u.ID,
				Username: u.Username,
				Name:     u.Name,
				Role:     1,
				Status:   intPtr(2),
			})
			return err
		case opDemote:
			_, _, err := updateUserInProtectedTx(db, userUpdateReq{
				ID:       u.ID,
				Username: u.Username,
				Name:     u.Name,
				Role:     2,
				Status:   intPtr(1),
			})
			return err
		case opDelete:
			_, err := deleteUsersInProtectedTx(db, []uint{u.ID})
			return err
		default:
			return fmt.Errorf("unknown op %s", kind)
		}
	}

	scenarios := []struct {
		name string
		op1  opKind
		op2  opKind
	}{
		{"disable_vs_disable", opDisable, opDisable},
		{"demote_vs_demote", opDemote, opDemote},
		{"delete_vs_delete", opDelete, opDelete},
		{"disable_vs_demote", opDisable, opDemote},
		{"disable_vs_delete", opDisable, opDelete},
		{"demote_vs_delete", opDemote, opDelete},
	}

	db1 := openConcurrentAdminMySQL(t, dsn)
	db2 := openConcurrentAdminMySQL(t, dsn)

	for _, sc := range scenarios {
		t.Run(sc.name, func(t *testing.T) {
			for iter := 0; iter < 5; iter++ {
				resetMySQLAdminTables(t, setupDB)

				a1 := models.User{Username: fmt.Sprintf("mysql_a1_%d", iter), Password: "h1", Name: "Admin 1", Role: 1, Status: 1, Token: "mtok_a1"}
				a2 := models.User{Username: fmt.Sprintf("mysql_a2_%d", iter), Password: "h2", Name: "Admin 2", Role: 1, Status: 1, Token: "mtok_a2"}
				if err := setupDB.Create(&a1).Error; err != nil {
					t.Fatal(err)
				}
				if err := setupDB.Create(&a2).Error; err != nil {
					t.Fatal(err)
				}

				start := make(chan struct{})
				errs := make([]error, 2)
				var wg sync.WaitGroup
				wg.Add(2)

				go func() {
					defer wg.Done()
					<-start
					errs[0] = execOp(db1, sc.op1, a1)
				}()
				go func() {
					defer wg.Done()
					<-start
					errs[1] = execOp(db2, sc.op2, a2)
				}()

				close(start)
				wg.Wait()

				var succeeded, keptOne int
				for i, err := range errs {
					switch {
					case err == nil:
						succeeded++
					case errors.Is(err, ErrUsersApiAtLeastKeepOne):
						keptOne++
					default:
						t.Fatalf("MySQL iter %d goroutine %d unexpected error: %v", iter, i, err)
					}
				}
				if succeeded != 1 || keptOne != 1 {
					t.Fatalf("MySQL iter %d expected 1 success + 1 ErrUsersApiAtLeastKeepOne, got succeeded=%d keptOne=%d errs=%v",
						iter, succeeded, keptOne, errs)
				}

				var activeAdmins int64
				if err := setupDB.Model(&models.User{}).Where("role = ? AND status = ?", 1, 1).Count(&activeAdmins).Error; err != nil {
					t.Fatal(err)
				}
				if activeAdmins != 1 {
					t.Fatalf("MySQL iter %d invariant violated: activeAdmins = %d, want 1", iter, activeAdmins)
				}
			}
		})
	}

	t.Run("mixed_storm_across_three_admins", func(t *testing.T) {
		conns := make([]*gorm.DB, 6)
		for i := range conns {
			conns[i] = openConcurrentAdminMySQL(t, dsn)
		}

		for iter := 0; iter < 3; iter++ {
			resetMySQLAdminTables(t, setupDB)

			admins := []models.User{
				{Username: fmt.Sprintf("mysql_storm_1_%d", iter), Password: "h1", Name: "S1", Role: 1, Status: 1, Token: "mst1"},
				{Username: fmt.Sprintf("mysql_storm_2_%d", iter), Password: "h2", Name: "S2", Role: 1, Status: 1, Token: "mst2"},
				{Username: fmt.Sprintf("mysql_storm_3_%d", iter), Password: "h3", Name: "S3", Role: 1, Status: 1, Token: "mst3"},
			}
			for i := range admins {
				if err := setupDB.Create(&admins[i]).Error; err != nil {
					t.Fatal(err)
				}
			}

			type task struct {
				kind  opKind
				admin models.User
			}
			tasks := []task{
				{opDisable, admins[0]},
				{opDemote, admins[1]},
				{opDelete, admins[2]},
				{opDelete, admins[0]},
				{opDisable, admins[1]},
				{opDemote, admins[2]},
			}

			start := make(chan struct{})
			errs := make([]error, len(tasks))
			var wg sync.WaitGroup
			for i, tk := range tasks {
				wg.Add(1)
				go func(idx int, tsk task) {
					defer wg.Done()
					<-start
					errs[idx] = execOp(conns[idx], tsk.kind, tsk.admin)
				}(i, tk)
			}
			close(start)
			wg.Wait()

			for i, err := range errs {
				if err != nil && !errors.Is(err, ErrUsersApiAtLeastKeepOne) && !errors.Is(err, errUsersApiNotFound) {
					t.Fatalf("MySQL storm iter %d task %d unexpected error: %v", iter, i, err)
				}
			}

			var activeAdmins int64
			if err := setupDB.Model(&models.User{}).Where("role = ? AND status = ?", 1, 1).Count(&activeAdmins).Error; err != nil {
				t.Fatal(err)
			}
			if activeAdmins < 1 {
				t.Fatalf("MySQL storm iter %d invariant violated: activeAdmins = %d", iter, activeAdmins)
			}
		}
	})
}
