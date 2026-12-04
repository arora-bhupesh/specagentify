import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { parseEnv } from './env';

@Global()
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: false,
      validate: (config) =>
        parseEnv({ ...process.env, ...config } as Record<string, unknown>),
    }),
  ],
})
export class AppConfigModule {}
