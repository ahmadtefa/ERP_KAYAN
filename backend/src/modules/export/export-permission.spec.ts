import { ForbiddenException } from '@nestjs/common';
import { ExportController } from './export.controller';

describe('exporting a document', () => {
  const allowed = (user: { permissions: string[]; isSuperAdmin?: boolean }) =>
    (ExportController.prototype as unknown as {
      allowedExport(u: unknown, read: string, exp: string): void;
    }).allowedExport.call({}, user, 'sales.invoices.read', 'sales.invoices.export');

  it('is not opened by the read permission alone', () => {
    expect(() => allowed({ permissions: ['sales.invoices.read'] })).toThrow(ForbiddenException);
  });
  it('is opened by the export permission', () => {
    expect(() => allowed({ permissions: ['sales.invoices.export'] })).not.toThrow();
  });
});
