import { Body, Controller, Get, Post } from '@nestjs/common';
import { Public, Roles, Who } from '../auth/auth.guard';
import { AuthService, Principal } from '../auth/auth.service';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  /** Вход оператора, администратора или партнёра. */
  @Public()
  @Post('login')
  login(@Body() b: { login: string; password: string }) {
    return this.auth.staffLogin(b?.login, b?.password);
  }

  /** Вход водителя по номеру телефона и паролю, который выдал администратор. */
  @Public()
  @Post('driver/login')
  driverLogin(@Body() b: { phone: string; password: string }) {
    return this.auth.driverLogin(b?.phone, b?.password);
  }

  @Roles('operator', 'partner', 'driver', 'system')
  @Get('me')
  me(@Who() who: Principal) {
    return who;
  }
}
