import { LogSpExecutorService } from '../common/database/log-sp-executor.service';
import { RateLimitLogService } from './rate-limit-log.service';

describe('RateLimitLogService', () => {
  let logSpExecutor: jest.Mocked<Pick<LogSpExecutorService, 'logCall'>>;
  let service: RateLimitLogService;

  beforeEach(() => {
    logSpExecutor = { logCall: jest.fn().mockResolvedValue(undefined) };
    service = new RateLimitLogService(
      logSpExecutor as unknown as LogSpExecutorService,
    );
  });

  it.each([
    ['PROJECT', 10, null],
    ['USER', 20, 'player-1'],
    ['COMPANY', 30, null],
  ] as const)(
    '%s 스코프는 limit_scope=%d로 인증된 project_id/company_id와 함께 기록한다',
    async (limitScope, code, gameUserId) => {
      await service.record({
        limitScope,
        action: 'CONFIRM',
        apiKey: 'api-key-1',
        projectId: 5,
        companyId: 9,
        gameUserId,
        retryAfterSec: 3,
        callerIp: '127.0.0.1',
      });

      expect(logSpExecutor.logCall).toHaveBeenCalledWith(
        'SP_LOG_COUPON_RATE_LIMIT_CREATE',
        [code, 20, 'api-key-1', 5, 9, gameUserId, 3, '127.0.0.1'],
      );
    },
  );
});
