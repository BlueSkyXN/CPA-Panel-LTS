import { apiClient } from './client';
import { isRecord } from '@/utils/helpers';
import {
  isRecentRequestBucketList,
  isRecentRequestCount,
  type ApiKeyUsageResponse,
} from '@/utils/recentRequests';

const API_KEY_USAGE_TIMEOUT_MS = 15 * 1000;

// Core 没有可统计的 API Key 时返回 {}。只在有记录时才创建供应商分组。
function isApiKeyUsageResponse(value: unknown): value is ApiKeyUsageResponse {
  if (!isRecord(value)) return false;
  return Object.entries(value).every(([provider, entries]) => {
    if (!provider.trim() || !isRecord(entries)) return false;
    const records = Object.entries(entries);
    return (
      records.length > 0 &&
      records.every(
        ([key, entry]) =>
          key.trim().length > 0 &&
          isRecord(entry) &&
          isRecentRequestCount(entry.success) &&
          isRecentRequestCount(entry.failed) &&
          isRecentRequestBucketList(entry.recent_requests ?? entry.recentRequests)
      )
    );
  });
}

export const apiKeyUsageApi = {
  async getUsage(): Promise<ApiKeyUsageResponse> {
    const response = await apiClient.get<unknown>('/observability/usage/api-keys', {
      timeout: API_KEY_USAGE_TIMEOUT_MS,
    });
    if (!isApiKeyUsageResponse(response)) throw new TypeError('Invalid API key usage response');
    return response;
  },
};
