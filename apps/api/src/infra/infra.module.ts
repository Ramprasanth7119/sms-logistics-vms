import { Global, Module } from "@nestjs/common";
import { ENV, loadEnv } from "../config/env";
import { DatabaseService } from "./database/database.service";
import { MailService } from "./messaging/mail.service";
import { SmsService } from "./messaging/sms.service";
import { RedisService } from "./redis/redis.service";
import { StorageService } from "./storage/storage.service";

@Global()
@Module({
  providers: [
    { provide: ENV, useFactory: () => loadEnv() },
    DatabaseService,
    RedisService,
    StorageService,
    MailService,
    SmsService,
  ],
  exports: [ENV, DatabaseService, RedisService, StorageService, MailService, SmsService],
})
export class InfraModule {}
