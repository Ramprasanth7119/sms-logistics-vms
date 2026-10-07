import { Controller, Get, HttpCode, ServiceUnavailableException } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";
import { DatabaseService } from "../../infra/database/database.service";
import { RedisService } from "../../infra/redis/redis.service";
import { Public } from "../auth/decorators";

@ApiTags("health")
@SkipThrottle()
@Controller("health")
export class HealthController {
  constructor(
    private readonly db: DatabaseService,
    private readonly redis: RedisService,
  ) {}

  /** Liveness: the process is running. */
  @Public()
  @Get("live")
  @HttpCode(200)
  live(): { status: "ok" } {
    return { status: "ok" };
  }

  /** Readiness: dependencies are reachable. Used by the load balancer. */
  @Public()
  @Get("ready")
  async ready(): Promise<{ status: "ok"; checks: Record<string, "ok"> }> {
    const checks: Record<string, "ok" | "down"> = {};
    await Promise.all([
      this.db.ping().then(() => (checks.database = "ok"), () => (checks.database = "down")),
      this.redis.ping().then(() => (checks.redis = "ok"), () => (checks.redis = "down")),
    ]);
    if (Object.values(checks).some((c) => c !== "ok")) throw new ServiceUnavailableException({ status: "degraded", checks });
    return { status: "ok", checks: checks as Record<string, "ok"> };
  }
}
