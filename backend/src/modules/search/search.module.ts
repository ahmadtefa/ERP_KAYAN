import { Module } from '@nestjs/common';

import { PrismaModule } from '../../common/prisma/prisma.module';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';
import { SearchIndexStatusService } from './search-index-status.service';

@Module({
  imports: [PrismaModule],
  controllers: [SearchController],
  providers: [SearchService, SearchIndexStatusService],
  exports: [SearchService, SearchIndexStatusService],
})
export class SearchModule {}
