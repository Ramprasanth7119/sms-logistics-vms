import {
  changePasswordRequest,
  forgotPasswordRequest,
  loginRequest,
  mfaVerifyRequest,
  otpRequest,
  otpVerifyRequest,
  refreshRequest,
  resetPasswordRequest,
  switchTenantRequest,
  totpConfirmRequest,
  totpDisableRequest,
} from "@vms/contracts";
import { createZodDto } from "nestjs-zod";

export class LoginDto extends createZodDto(loginRequest) {}
export class MfaVerifyDto extends createZodDto(mfaVerifyRequest) {}
export class OtpRequestDto extends createZodDto(otpRequest) {}
export class OtpVerifyDto extends createZodDto(otpVerifyRequest) {}
export class RefreshDto extends createZodDto(refreshRequest) {}
export class SwitchTenantDto extends createZodDto(switchTenantRequest) {}
export class ForgotPasswordDto extends createZodDto(forgotPasswordRequest) {}
export class ResetPasswordDto extends createZodDto(resetPasswordRequest) {}
export class ChangePasswordDto extends createZodDto(changePasswordRequest) {}
export class TotpConfirmDto extends createZodDto(totpConfirmRequest) {}
export class TotpDisableDto extends createZodDto(totpDisableRequest) {}
