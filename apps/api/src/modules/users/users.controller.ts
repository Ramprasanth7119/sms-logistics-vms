import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import {
  createUserRequest,
  listUsersQuery,
  type Page,
  type PermissionItem,
  type RoleItem,
  updateMembershipRequest,
  type UserListItem,
} from "@vms/contracts";
import { PERMISSIONS, type Permission, SYSTEM_ROLE_KEYS, SYSTEM_ROLES } from "@vms/permissions";
import { createZodDto } from "nestjs-zod";
import type { AuthContext } from "../../common/context/request-context";
import { CurrentAuth, RequirePermissions } from "../auth/decorators";
import { canAssignRole } from "./grant-policy";
import { UsersService } from "./users.service";

class ListUsersQueryDto extends createZodDto(listUsersQuery) {}
class CreateUserDto extends createZodDto(createUserRequest) {}
class UpdateMembershipDto extends createZodDto(updateMembershipRequest) {}

@ApiTags("users")
@Controller("users")
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @RequirePermissions("user.read")
  @Get()
  list(@Query() query: ListUsersQueryDto): Promise<Page<UserListItem>> {
    return this.users.list(query);
  }

  @RequirePermissions("user.read")
  @Get(":membershipId")
  get(@Param("membershipId", new ParseUUIDPipe()) membershipId: string): Promise<UserListItem> {
    return this.users.get(membershipId);
  }

  @RequirePermissions("user.manage")
  @Post()
  create(@CurrentAuth() auth: AuthContext, @Body() body: CreateUserDto): Promise<UserListItem> {
    return this.users.create(auth, body);
  }

  @RequirePermissions("user.manage")
  @Patch(":membershipId")
  update(
    @CurrentAuth() auth: AuthContext,
    @Param("membershipId", new ParseUUIDPipe()) membershipId: string,
    @Body() body: UpdateMembershipDto,
  ): Promise<UserListItem> {
    return this.users.update(auth, membershipId, body);
  }

  @RequirePermissions("user.manage")
  @Post(":membershipId/resend-invite")
  @HttpCode(202)
  async resendInvite(@Param("membershipId", new ParseUUIDPipe()) membershipId: string): Promise<{ status: "sent" }> {
    await this.users.resendInvite(membershipId);
    return { status: "sent" };
  }
}

@ApiTags("roles")
@Controller()
export class RolesController {
  @RequirePermissions("role.read")
  @Get("roles")
  roles(@CurrentAuth() auth: AuthContext): RoleItem[] {
    return SYSTEM_ROLE_KEYS.map((key) => {
      const role = SYSTEM_ROLES[key];
      const scopes = auth.scope === "tenant" ? role.allowedScopes : role.allowedScopes.filter((s) => s !== "tenant");
      return {
        key,
        name: role.name,
        description: role.description,
        allowedScopes: [...role.allowedScopes],
        permissions: [...role.permissions],
        assignable: canAssignRole(auth, key) && scopes.length > 0,
      };
    });
  }

  @RequirePermissions("role.read")
  @Get("permissions")
  permissions(): PermissionItem[] {
    return (Object.keys(PERMISSIONS) as Permission[])
      .filter((key) => !key.startsWith("platform."))
      .map((key) => ({ key, module: PERMISSIONS[key].module, description: PERMISSIONS[key].description }));
  }
}
