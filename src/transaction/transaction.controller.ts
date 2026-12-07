import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import 'multer';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../auth/decorators/current-user.decorator.js';
import { contentDisposition } from '../common/content-disposition.js';
import { RateLimit } from '../common/rate-limit.guard.js';
import { TransactionService } from './transaction.service.js';
import { CreateTransactionDto } from './dto/create-transaction.dto.js';
import { UpdateTransactionDto } from './dto/update-transaction.dto.js';
import { PageTransactionsQuery } from './dto/page-transactions.dto.js';

const MAX_RECEIPT_BYTES = 15 * 1024 * 1024;
const UPLOAD_RATE_LIMIT = { limit: 20, windowMs: 60_000 };

@UseGuards(JwtAuthGuard)
@Controller('businesses/:businessId/transactions')
export class TransactionController {
  constructor(private readonly transactionService: TransactionService) {}

  @Post()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Param('businessId') businessId: string,
    @Body() dto: CreateTransactionDto,
  ) {
    return this.transactionService.create(user.id, businessId, dto);
  }

  @Get()
  findAll(
    @CurrentUser() user: AuthenticatedUser,
    @Param('businessId') businessId: string,
    @Query('accountId') accountId?: string,
  ) {
    return this.transactionService.findAllForBusiness(user.id, businessId, accountId);
  }

  // Paged and searchable (for the app): `?limit=30&cursor=<nextCursor>&q=&type=&categoryId=&accountId=`
  @Get('page')
  findPage(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string, @Query() query: PageTransactionsQuery) {
    return this.transactionService.findPage(user.id, businessId, query);
  }

  @Get('balance')
  getBalance(@CurrentUser() user: AuthenticatedUser, @Param('businessId') businessId: string) {
    return this.transactionService.getBalance(user.id, businessId);
  }

  @Get(':id')
  findOne(
    @CurrentUser() user: AuthenticatedUser,
    @Param('businessId') businessId: string,
    @Param('id') id: string,
  ) {
    return this.transactionService.findOneForBusiness(user.id, businessId, id);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: UpdateTransactionDto,
  ) {
    return this.transactionService.update(user.id, businessId, id, dto);
  }

  @Delete(':id')
  remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('businessId') businessId: string,
    @Param('id') id: string,
  ) {
    return this.transactionService.remove(user.id, businessId, id);
  }

  @RateLimit(UPLOAD_RATE_LIMIT)
  @Post(':id/receipt')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_RECEIPT_BYTES } }))
  attachReceipt(
    @CurrentUser() user: AuthenticatedUser,
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.transactionService.attachReceipt(user.id, businessId, id, file);
  }

  @Get(':id/receipt')
  async getReceipt(
    @CurrentUser() user: AuthenticatedUser,
    @Param('businessId') businessId: string,
    @Param('id') id: string,
  ) {
    const { buffer, filename, mimeType } = await this.transactionService.getReceipt(user.id, businessId, id);
    return new StreamableFile(buffer, {
      type: mimeType,
      // attachment: if the address is ever opened directly, the file downloads instead of rendering on the API's origin
      disposition: contentDisposition('attachment', filename),
    });
  }
}
