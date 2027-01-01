package database

import (
	"errors"
	"log"
	"time"

	"leon-panel/lib/credential"
	"leon-panel/models"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func NotFoundAndCreateUser(db *gorm.DB) error {
	return prepareAdmin(db, false)
}

// ResetAdmin replaces the first active administrator's credential. It never
// enables a disabled user, promotes a member or silently creates a new owner.
func ResetAdmin(db *gorm.DB) error {
	return prepareAdmin(db, true)
}

func prepareAdmin(db *gorm.DB, reset bool) error {
	var issued, previous string
	err := models.UserWriteTransaction(db, func(tx *gorm.DB) error {
		var admin models.User
		locked := tx.Clauses(clause.Locking{Strength: "UPDATE"})
		err := locked.Where("role = 1 AND status = 1").Order("id").First(&admin).Error
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		if err != nil {
			if reset {
				return errors.New("no active administrator")
			}
			var count int64
			if err := tx.Unscoped().Model(&models.User{}).Count(&count).Error; err != nil {
				return err
			}
			if count != 0 {
				return nil
			}
			const account = "admin@leon.local"
			admin = models.User{Username: account, Name: account, Mail: account, Status: 1, Role: 1}
		} else if !reset && !credential.SetupExpired(admin.Password, time.Now()) {
			return nil
		}

		previous = admin.Password
		issued, err = credential.IssueSetup(admin.Username, time.Now())
		if err != nil {
			return err
		}
		if admin.ID == 0 {
			// Also serializes an empty-table race under MySQL READ COMMITTED.
			admin.ID = 1
			admin.Password = issued
			return tx.Create(&admin).Error
		}
		return models.ReplacePassword(tx, admin, issued)
	})
	if err != nil {
		if cleanupErr := credential.RemoveSetup(issued); cleanupErr != nil {
			log.Print("Remove unused setup file from conf/admin-setup")
		}
		return err
	}
	if issued != "" {
		if cleanupErr := credential.RemoveSetup(previous); cleanupErr != nil {
			log.Print("Remove expired setup file from conf/admin-setup")
		}
		log.Print("Administrator setup required. Read the protected file in conf/admin-setup within 30 minutes.")
	}
	return nil
}
