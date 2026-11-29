import { Body, Controller, ForbiddenException, Get, Param, Patch, Post, Query } from '@nestjs/common';
import {
  AuthUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import {
  CreateCustomerDto,
  ListPartiesDto,
  UpdateCustomerDto,
} from './dto/party.dto';
import { branchReadScope } from '../../common/auth/branch-read-scope';
import { PartiesService } from './parties.service';

@Controller('parties/customers')
export class CustomersController {
  constructor(private readonly service: PartiesService) {}

  @Get()
  @RequirePermissions('parties.customers.read')
  findAll(@CurrentUser() user: AuthUser, @Query() query: ListPartiesDto) {
    return this.service.findAll(user.companyId, 'customer', query);
  }

  // What a new customer starts with: the payment-term method the company chose last.
  @Get('term-defaults')
  @RequirePermissions('parties.customers.read')
  termDefaults(@CurrentUser() user: AuthUser) {
    return this.service.termDefaults(user.companyId);
  }

  // Declared before ':id' so 'summary' is never read as an identifier.
  @Get('summary/:id')
  @RequirePermissions('parties.customers.read')
  summary(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.summary(user.companyId, 'customer', id);
  }

  @Get('statement/:id')
  @RequirePermissions('parties.customers.read')
  statement(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('branchId') branchId?: string,
  ) {
    // A branch filter is allowed only inside the user's own branch scope.
    const scope = branchReadScope(user);
    if (branchId && scope !== null && !scope.includes(branchId)) {
      throw new ForbiddenException({ code: 'BRANCH_OUTSIDE_ASSIGNMENT', message: 'That branch is outside your assignment. / هذا الفرع خارج الفروع المسندة إليك.' });
    }
    return this.service.statement(user.companyId, 'customer', id, { from, to, ...(branchId ? { branchId } : {}) });
  }

  @Get(':id')
  @RequirePermissions('parties.customers.read')
  findOne(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.findOne(user.companyId, 'customer', id);
  }

  @Post()
  @RequirePermissions('parties.customers.create')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateCustomerDto) {
    return this.service.create(user.companyId, user.userId, 'customer', dto);
  }

  @Patch(':id')
  @RequirePermissions('parties.customers.update')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateCustomerDto,
  ) {
    return this.service.update(user.companyId, user.userId, 'customer', id, dto);
  }

  @Post(':id/deactivate')
  @RequirePermissions('parties.customers.update')
  deactivate(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.deactivate(user.companyId, user.userId, 'customer', id);
  }
}
