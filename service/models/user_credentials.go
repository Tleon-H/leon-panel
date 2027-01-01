package models

import (
	"errors"
	"strings"
	"time"

	"gorm.io/gorm"
)

// EnsureUserPasswordCapacity widens only a narrower column. Never migrate a
// user's credential on startup. SQLite's VARCHAR(n) already accepts long strings
// in restored databases, including before their first restart.
func EnsureUserPasswordCapacity(db *gorm.DB) error {
	if db == nil {
		return errors.New("database is not open")
	}
	if !db.Migrator().HasTable(&User{}) {
		return nil
	}
	columns, err := db.Migrator().ColumnTypes(&User{})
	if err != nil {
		return err
	}
	for _, column := range columns {
		if column.Name() != "password" {
			continue
		}
		size, ok := column.Length()
		if ok && size >= 128 {
			return nil
		}
		if !ok && db.Name() == "sqlite" && strings.EqualFold(column.DatabaseTypeName(), "text") {
			return nil
		}
		if db.Name() != "sqlite" {
			return db.Migrator().AlterColumn(&User{}, "Password")
		}
		// SQLite rebuilds the table. Keep dependent objects and the high-water
		// mark (which may exceed MAX(id)) in the same transaction as the copy.
		return db.Connection(func(conn *gorm.DB) error {
			var foreignKeys int
			if err := conn.Raw("PRAGMA foreign_keys").Scan(&foreignKeys).Error; err != nil {
				return err
			}
			if foreignKeys != 0 {
				if err := conn.Exec("PRAGMA foreign_keys = OFF").Error; err != nil {
					return err
				}
				defer conn.Exec("PRAGMA foreign_keys = ON")
			}
			return conn.Transaction(func(tx *gorm.DB) error {
				var objects []string
				if err := tx.Raw("SELECT sql FROM sqlite_master WHERE tbl_name = 'user' AND type IN ('index','trigger') AND sql IS NOT NULL").Scan(&objects).Error; err != nil {
					return err
				}
				var seq int64
				if tx.Migrator().HasTable("sqlite_sequence") {
					if err := tx.Raw("SELECT COALESCE(MAX(seq),0) FROM sqlite_sequence WHERE name='user'").Scan(&seq).Error; err != nil {
						return err
					}
				}
				if err := tx.Migrator().AlterColumn(&User{}, "Password"); err != nil {
					return err
				}
				for _, ddl := range objects {
					if err := tx.Exec(ddl).Error; err != nil {
						return err
					}
				}
				if seq > 0 {
					return tx.Exec("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name='user'", seq).Error
				}
				return nil
			})
		})
	}
	return errors.New("user table lacks password column")
}

// UserWriteTransaction locks before reading on SQLite, avoiding DEFERRED
// read-to-write lock upgrades. MySQL callers select affected rows FOR UPDATE.
func UserWriteTransaction(db *gorm.DB, fn func(tx *gorm.DB) error) error {
	if db.Name() != "sqlite" {
		return db.Transaction(fn)
	}
	return db.Connection(func(connDB *gorm.DB) error {
		tx := connDB.Session(&gorm.Session{SkipDefaultTransaction: true})
		for attempt := 0; ; attempt++ {
			err := tx.Exec("BEGIN IMMEDIATE").Error
			if err == nil {
				break
			}
			msg := strings.ToLower(err.Error())
			if attempt >= 19 || (!strings.Contains(msg, "database is locked") && !strings.Contains(msg, "sqlite_busy")) {
				return err
			}
			time.Sleep(time.Duration(attempt+1) * 10 * time.Millisecond)
		}
		committed := false
		defer func() {
			if !committed {
				tx.Exec("ROLLBACK")
			}
		}()
		if err := fn(tx); err != nil {
			return err
		}
		if err := tx.Exec("COMMIT").Error; err != nil {
			return err
		}
		committed = true
		return nil
	})
}

// ReplacePassword revokes persistent and ephemeral sessions in the same
// transaction. Compare against the exact snapshot before the slow password work.
func ReplacePassword(tx *gorm.DB, original User, encoded string) error {
	update := tx.Model(&User{}).Where("id = ? AND status = ? AND role = ?", original.ID, 1, original.Role)
	if tx.Name() == "mysql" {
		update = update.Where("BINARY COALESCE(password,'') = ? AND BINARY COALESCE(token,'') = ?", original.Password, original.Token)
	} else {
		update = update.Where("COALESCE(password,'') = ? AND COALESCE(token,'') = ?", original.Password, original.Token)
	}
	res := update.Updates(map[string]any{"password": encoded, "token": ""})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected != 1 {
		return gorm.ErrRecordNotFound
	}
	return DeleteUserSessionsByUserIDs(tx, original.ID)
}
