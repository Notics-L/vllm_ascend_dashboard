import type { RequestOptions } from '@@/plugin-request/request';
import type { RequestConfig } from '@umijs/max';
import { getIntl, getLocale, history } from '@umijs/max';
import { message } from 'antd';

export interface ApiResponse<T = unknown> {
  code: string;
  message: string;
  data: T;
  request_id?: string | null;
}

const LOGIN_PATH = '/user/login';
const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function isApiResponse(value: unknown): value is ApiResponse {
  return (
    typeof value === 'object' &&
    value !== null &&
    'code' in value &&
    typeof (value as { code?: unknown }).code === 'string'
  );
}

export function extractApiErrorMessage(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') {
    return undefined;
  }
  const bizInfo = (error as { info?: unknown }).info;
  if (isApiResponse(bizInfo) && bizInfo.message) {
    return bizInfo.message;
  }
  const responseData = (error as { response?: { data?: unknown } }).response
    ?.data;
  if (isApiResponse(responseData) && responseData.message) {
    return responseData.message;
  }
  return undefined;
}

function redirectToLogin(): void {
  const { pathname, search, hash } = history.location;
  if (pathname === LOGIN_PATH) {
    return;
  }
  history.replace(
    `${LOGIN_PATH}?redirect=${encodeURIComponent(pathname + search + hash)}`,
  );
}

/**
 * Unified request/response and error handling aligned with backend ApiResponse:
 * { code, message, data, request_id }
 */
export const errorConfig: RequestConfig = {
  errorConfig: {
    errorThrower: (res) => {
      if (isApiResponse(res) && res.code !== 'ok') {
        const error: any = new Error(res.message || res.code);
        error.name = 'BizError';
        error.info = res;
        throw error;
      }
    },
    errorHandler: (error: any, opts: any) => {
      if (opts?.skipErrorHandler) throw error;

      const status = error?.response?.status as number | undefined;
      const apiMessage = extractApiErrorMessage(error);

      if (status === 401) {
        redirectToLogin();
        return;
      }

      if (apiMessage) {
        message.error(apiMessage);
        return;
      }

      if (error?.response) {
        message.error(`Response status: ${error.response.status}`);
      } else if (typeof navigator !== 'undefined' && !navigator.onLine) {
        message.error(
          getIntl().formatMessage({
            id: 'app.request.offline',
            defaultMessage:
              'Network unavailable. Please check your connection and try again.',
          }),
        );
      } else if (error?.request) {
        message.error('None response! Please retry.');
      } else {
        message.error('Request error, please retry.');
      }
    },
  },

  requestInterceptors: [
    (config: RequestOptions) => {
      const headers: Record<string, string> = {
        ...(config.headers as Record<string, string> | undefined),
      };
      const method = (config.method ?? 'GET').toUpperCase();
      if (STATE_CHANGING_METHODS.has(method) && !headers['X-Dashboard-Request']) {
        headers['X-Dashboard-Request'] = '1';
      }
      if (!headers['Accept-Language']) {
        try {
          const locale = getLocale();
          if (locale) {
            headers['Accept-Language'] = locale;
          }
        } catch {
          // Ignore when called outside Umi locale runtime (e.g. unit tests).
        }
      }
      return { ...config, headers };
    },
  ],

  responseInterceptors: [],
};
