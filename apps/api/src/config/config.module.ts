import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { parseEnv } from './env';

@Global()
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: false,
      // Read only the validated values. Otherwise `get` falls back to the raw
      // process.env value when a validated one is undefined, so a blank line
      // like `PUBLIC_API_URL=` (as in env.example) came back as '' instead of
      // undefined and skipped every default.
      skipProcessEnv: true,
      validate: (config) =>
        parseEnv({ ...process.env, ...config } as Record<string, unknown>),
    }),
  ],
})
export class AppConfigModule {}
