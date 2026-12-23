import { Injectable } from '@nestjs/common';

import { PrismaService } from '../common/prisma/prisma.service';
import { PluginManifest } from './plugin-manifest';

export interface InstalledPlugin {
  id: string;
  nameAr: string;
  nameEn: string;
  version: string;
  pluginApi: number;
  coreMin: string;
  manifest: PluginManifest;
  isActive: boolean;
  /// Installed from a package with no vendor signature: the screen says so.
  unsigned: boolean;
  installedAt: Date;
  companies: { companyId: string; enabled: boolean; activatedAt: Date | null; expiresAt: Date | null }[];
}

/**
 * What is installed, and which company may use it.
 *
 * Only bookkeeping lives here. An add-on's own rows are in its own schema, so
 * deleting a row from these two tables can never destroy a company's data -
 * and installing an add-on can never rewrite one.
 */
@Injectable()
export class PluginStore {
  constructor(private readonly prisma: PrismaService) {}

  async list(): Promise<InstalledPlugin[]> {
    const rows = await this.prisma.plugin.findMany({
      include: { companies: true },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => ({
      id: row.id,
      nameAr: row.nameAr,
      nameEn: row.nameEn,
      version: row.version,
      pluginApi: row.pluginApi,
      coreMin: row.coreMin,
      manifest: row.manifest as unknown as PluginManifest,
      isActive: row.isActive,
      unsigned: row.unsigned,
      installedAt: row.installedAt,
      companies: row.companies.map((company) => ({
        companyId: company.companyId,
        enabled: company.enabled,
        activatedAt: company.activatedAt,
        expiresAt: company.expiresAt,
      })),
    }));
  }

  async get(id: string): Promise<InstalledPlugin | null> {
    const rows = await this.list();
    return rows.find((row) => row.id === id) ?? null;
  }

  async recordInstalled(manifest: PluginManifest, unsigned = false): Promise<void> {
    const data = {
      nameAr: manifest.nameAr,
      nameEn: manifest.nameEn,
      version: manifest.version,
      pluginApi: manifest.pluginApi,
      coreMin: manifest.coreMin,
      manifest: manifest as unknown as object,
      isActive: true,
      unsigned,
    };
    await this.prisma.plugin.upsert({
      where: { id: manifest.id },
      create: { id: manifest.id, ...data },
      update: data,
    });
  }

  async setActive(id: string, isActive: boolean): Promise<void> {
    await this.prisma.plugin.update({ where: { id }, data: { isActive } });
  }

  async forget(id: string): Promise<void> {
    await this.prisma.plugin.deleteMany({ where: { id } });
  }

  /** Add-ons that declare the given add-on as a requirement. */
  async dependantsOf(id: string): Promise<string[]> {
    const installed = await this.list();
    return installed.filter((plugin) => (plugin.manifest.requires ?? []).includes(id)).map((plugin) => plugin.id);
  }

  async enableForCompany(
    id: string,
    companyId: string,
    details: { expiresAt: Date | null; keyFingerprint: string | null },
  ): Promise<void> {
    const data = {
      enabled: true,
      activatedAt: new Date(),
      expiresAt: details.expiresAt,
      keyFingerprint: details.keyFingerprint,
    };
    await this.prisma.pluginCompany.upsert({
      where: { pluginId_companyId: { pluginId: id, companyId } },
      create: { pluginId: id, companyId, ...data },
      update: data,
    });
  }

  async disableForCompany(id: string, companyId: string): Promise<void> {
    await this.prisma.pluginCompany.updateMany({
      where: { pluginId: id, companyId },
      data: { enabled: false, activatedAt: null, expiresAt: null },
    });
  }

  /** The add-ons this company may use right now: installed, active, enabled, not expired. */
  async enabledForCompany(companyId: string, now: Date = new Date()): Promise<InstalledPlugin[]> {
    const installed = await this.list();
    return installed.filter((plugin) => {
      if (!plugin.isActive) return false;
      const row = plugin.companies.find((company) => company.companyId === companyId);
      if (!row || !row.enabled) return false;
      if (row.expiresAt && row.expiresAt.getTime() < now.getTime()) return false;
      return true;
    });
  }

  async isEnabledForCompany(id: string, companyId: string, now: Date = new Date()): Promise<boolean> {
    const enabled = await this.enabledForCompany(companyId, now);
    return enabled.some((plugin) => plugin.id === id);
  }
}
