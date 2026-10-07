import { Module } from "@nestjs/common";
import { AccessService } from "./access.service";
import { AuthController } from "./auth.controller";
import { AuthService } from "./auth.service";
import { AuthGuard, PermissionsGuard } from "./guards";
import { MfaService } from "./mfa.service";
import { SessionService } from "./session.service";
import { TokenService } from "./token.service";
import { UserDirectoryService } from "./user-directory.service";

@Module({
  controllers: [AuthController],
  providers: [
    AuthService,
    AccessService,
    MfaService,
    SessionService,
    TokenService,
    UserDirectoryService,
    AuthGuard,
    PermissionsGuard,
  ],
  exports: [AuthService, AccessService, SessionService, TokenService, UserDirectoryService, AuthGuard, PermissionsGuard],
})
export class AuthModule {}
