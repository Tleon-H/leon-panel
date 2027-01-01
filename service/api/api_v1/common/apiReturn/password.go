package apiReturn

import (
	"errors"
	"github.com/gin-gonic/gin"
	"leon-panel/lib/credential"
)

// PasswordError keeps internal details out of client responses.
func PasswordError(c *gin.Context, err error) {
	if errors.Is(err, credential.ErrActorChanged) {
		ErrorByCode(c, 1011)
		return
	}
	if errors.Is(err, credential.ErrPolicy) {
		ErrorByCode(c, 1009)
		return
	}
	if errors.Is(err, credential.ErrBusy) {
		ErrorByCode(c, 1010)
		return
	}
	ErrorByCode(c, ERROR_CODE_DATA_DATABASE)
}
