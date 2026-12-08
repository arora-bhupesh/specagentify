import { Logger } from '@nestjs/common';

// Unit tests assert behaviour, not log output; keep the runner quiet.
Logger.overrideLogger(false);
