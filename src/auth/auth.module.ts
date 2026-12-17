import { Module } from '@nestjs/common';
import { JwtModule, JwtModuleOptions } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import { PassportModule } from '@nestjs/passport';
import { ConfigService } from '@nestjs/config';
import { UsersModule } from '../users/users.module';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { JwtStrategy } from './strategies/jwt.strategy';
import { VerComoService } from './ver-como.service';
import { RegistroVerComo, RegistroVerComoSchema } from './schemas/registro-ver-como.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { Role, RoleSchema } from '../roles/schemas/role.schema';
import { Cliente, ClienteSchema } from '../clientes/schemas/cliente.schema';

@Module({
  imports: [
    UsersModule,
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Role.name, schema: RoleSchema },
      { name: Cliente.name, schema: ClienteSchema },
      { name: RegistroVerComo.name, schema: RegistroVerComoSchema },
    ]),
    PassportModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService): JwtModuleOptions => ({
        secret: configService.get<string>('JWT_SECRET'),
        // JWT_EXPIRES_IN es un string tipo "15m" leído de env; @nestjs/jwt tipa
        // expiresIn contra el union literal de la lib `ms`, de ahí el cast.
        signOptions: { expiresIn: configService.get<string>('JWT_EXPIRES_IN') as never },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, JwtStrategy, VerComoService],
  exports: [AuthService, JwtModule],
})
export class AuthModule {}
