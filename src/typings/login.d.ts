declare namespace Login{

    interface LoginReqest{
        username:string 
        password:string
        newPassword?:string
        vcode?:string
        remember?:boolean
    }

	interface LoginResponse extends User.Info{
		token :string
	}

    interface ResetPasswordByVCodeReqest extends System.Register.SendRegisterVcodeRquest{
    }

}