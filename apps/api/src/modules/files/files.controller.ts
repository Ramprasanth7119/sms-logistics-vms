import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { createUploadRequest, type CreateUploadResponse, type DownloadUrlResponse, type FileItem } from "@vms/contracts";
import { createZodDto } from "nestjs-zod";
import type { AuthContext } from "../../common/context/request-context";
import { CurrentAuth, RequirePermissions } from "../auth/decorators";
import { FilesService } from "./files.service";

class CreateUploadDto extends createZodDto(createUploadRequest) {}

@ApiTags("files")
@Controller("files")
export class FilesController {
  constructor(private readonly files: FilesService) {}

  @RequirePermissions("file.upload")
  @Post("uploads")
  createUpload(@CurrentAuth() auth: AuthContext, @Body() body: CreateUploadDto): Promise<CreateUploadResponse> {
    return this.files.createUpload(auth, body);
  }

  @RequirePermissions("file.upload")
  @Post(":id/complete")
  @HttpCode(200)
  complete(@CurrentAuth() auth: AuthContext, @Param("id", new ParseUUIDPipe()) id: string): Promise<FileItem> {
    return this.files.complete(auth, id);
  }

  @RequirePermissions("file.read")
  @Get(":id")
  get(@Param("id", new ParseUUIDPipe()) id: string): Promise<FileItem> {
    return this.files.get(id);
  }

  @RequirePermissions("file.read")
  @Get(":id/download-url")
  downloadUrl(@Param("id", new ParseUUIDPipe()) id: string): Promise<DownloadUrlResponse> {
    return this.files.downloadUrl(id);
  }
}
