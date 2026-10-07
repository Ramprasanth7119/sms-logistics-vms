import { Body, Controller, Get, HttpCode, Post, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { syncPullQuery, syncPushRequest, type SyncPullResponse, type SyncPushResponse, type SyncStatusResponse } from "@vms/contracts";
import { createZodDto } from "nestjs-zod";
import type { AuthContext } from "../../common/context/request-context";
import { Authenticated, CurrentAuth } from "../auth/decorators";
import { SyncService } from "./sync.service";

class SyncPullQueryDto extends createZodDto(syncPullQuery) {}
class SyncPushRequestDto extends createZodDto(syncPushRequest) {}

/** Offline sync for web and mobile. Record-level access is enforced per entity inside the service. */
@ApiTags("sync")
@Controller("sync")
export class SyncController {
  constructor(private readonly sync: SyncService) {}

  @Authenticated()
  @Get("status")
  status(@CurrentAuth() auth: AuthContext): Promise<SyncStatusResponse> {
    return this.sync.status(auth);
  }

  @Authenticated()
  @Get("pull")
  pull(@CurrentAuth() auth: AuthContext, @Query() q: SyncPullQueryDto): Promise<SyncPullResponse> {
    return this.sync.pull(auth, q.cursor, q.limit);
  }

  @Authenticated()
  @Post("push")
  @HttpCode(200)
  async push(@CurrentAuth() auth: AuthContext, @Body() body: SyncPushRequestDto): Promise<SyncPushResponse> {
    return { results: await this.sync.push(auth, body.mutations) };
  }
}
