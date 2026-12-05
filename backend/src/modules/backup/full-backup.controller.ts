import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
  UseGuards,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { createReadStream } from "fs";
import { unlink } from "fs/promises";
import { diskStorage } from "multer";
import { tmpdir } from "os";
import type { Response } from "express";

import { SuperAdminGuard } from "../../common/guards/super-admin.guard";
import { AllowQueryToken } from "../../common/decorators/allow-query-token.decorator";
import {
  AuthUser,
  CurrentUser,
} from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/require-permissions.decorator";
import { MaintenanceService } from "../../common/maintenance/maintenance";
import { FullBackupService } from "./full-backup.service";

interface UploadedDump {
  originalname: string;
  mimetype: string;
  size: number;
  /// Where the upload was streamed to; the file is never held in memory.
  path: string;
}

/**
 * Full-database backups: take one, list them, download one, put one back.
 *
 * Every route needs `admin.backup`. These files hold the whole database —
 * every company and every user — so they are the most sensitive artefact the
 * program produces, and taking or restoring one is never an accident.
 */
@Controller("backup/full")
@RequirePermissions("admin.backup")
@UseGuards(SuperAdminGuard)
export class FullBackupController {
  constructor(
    private readonly service: FullBackupService,
    private readonly maintenance: MaintenanceService,
  ) {}

  /// What this machine can do, and the state of the system right now.
  @Get("capabilities")
  async capabilities() {
    return {
      ...(await this.service.capabilities()),
      maintenance: this.maintenance.status,
    };
  }

  /// How a restore is going, for the screen to poll while it waits.
  @Get("status")
  status() {
    return this.maintenance.status;
  }

  /// The backups sitting in the backup folder on the server.
  @Get()
  list() {
    return this.service.list();
  }

  /// Takes a new full backup.
  @Post()
  create(@CurrentUser() user: AuthUser) {
    return this.service.createFull(user.userId);
  }

  /// Reads a backup back from disk and reports what is inside it. A backup
  /// nobody has ever read is a hope, not a backup.
  @Post(":name/verify")
  verify(@Param("name") name: string) {
    return this.service.verify(name);
  }

  /// One backup file, as a download.
  @Get(":name/download")
  @AllowQueryToken()
  async download(
    @CurrentUser() user: AuthUser,
    @Param("name") name: string,
    @Res() response: Response,
  ): Promise<void> {
    const file = await this.service.locate(name);
    response.setHeader("Content-Type", "application/octet-stream");
    response.setHeader(
      "Content-Disposition",
      `attachment; filename="${file.name}"`,
    );
    response.setHeader("Content-Length", String(file.size));
    response.setHeader("Cache-Control", "no-store");
    // Streamed: a database dump can be larger than the memory this machine
    // can spare, and the download starts at once either way.
    await new Promise<void>((resolveStream) => {
      const stream = createReadStream(file.path);
      stream.on("error", () => {
        response.destroy();
        resolveStream();
      });
      response.on("close", () => {
        stream.destroy();
        resolveStream();
      });
      stream.on("end", () => resolveStream());
      stream.pipe(response);
    });
  }

  @Delete(":name")
  remove(@CurrentUser() user: AuthUser, @Param("name") name: string) {
    return this.service.remove(name, user.userId);
  }

  /**
   * Restores the whole database, from an uploaded file or one on the server.
   *
   * Like a reset, this needs the administrator's own password and the typed
   * word RESTORE, both checked on the server: it replaces everything.
   */
  @Post("restore")
  @UseInterceptors(
    FileInterceptor("file", {
      storage: diskStorage({ destination: tmpdir() }),
      limits: { fileSize: 2 * 1024 * 1024 * 1024 },
    }),
  )
  async restore(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: UploadedDump | undefined,
    @Body()
    body: { fileName?: string; password?: string; confirmation?: string },
    @Query() query: { fileName?: string },
  ) {
    // The password and the typed word travel in the body only: a query
    // string ends up in logs.
    try {
      return await this.service.restore(
        {
          uploaded: file?.path
            ? { path: file.path, originalName: file.originalname }
            : undefined,
          fileName: body?.fileName ?? query?.fileName,
          password:
            typeof body?.password === "string" ? body.password : undefined,
          confirmation:
            typeof body?.confirmation === "string"
              ? body.confirmation
              : undefined,
        },
        user.userId,
      );
    } finally {
      // Whatever happened, the temporary upload does not stay on disk.
      if (file?.path) await unlink(file.path).catch(() => undefined);
    }
  }
}
