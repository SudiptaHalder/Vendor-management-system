// apps/api/src/services/sap/shared/SAPAuth.ts


import axios, { AxiosInstance } from 'axios';
import { scrubAxiosError } from './scrubAxiosError';

export class SAPAuth {
  private static instance: SAPAuth;
  private static schedInstance: SAPAuth;
  private axiosInstance: AxiosInstance;

  private constructor(username: string, password: string) {
    const baseURL = process.env.SAP_BASE_URL;

    if (!baseURL || !username || !password) {
      throw new Error('SAP credentials not configured');
    }

    this.axiosInstance = axios.create({
      baseURL: baseURL.replace(/\/$/, ''),
      timeout: parseInt(process.env.SAP_TIMEOUT || '30000'),
      auth: { username, password },
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'sap-client': process.env.SAP_CLIENT || '100',
        'sap-language': process.env.SAP_LANGUAGE || 'EN'
      }
    });

    this.setupInterceptors();
  }

  static getInstance(): SAPAuth {
    if (!SAPAuth.instance) {
      SAPAuth.instance = new SAPAuth(process.env.SAP_USERNAME as string, process.env.SAP_PASSWORD as string);
    }
    return SAPAuth.instance;
  }

  /**
   * Separate technical user for Scheduling Agreement Integration
   * (SAP_COM_0103 / API_SCHED_AGRMT_PROCESS_SRV) - VMS_USER is not authorized
   * for this scenario; it's tied to a different Communication System
   * (SCHED_SYS) with its own dedicated user (SCHED_USER).
   */
  static getSchedInstance(): SAPAuth {
    if (!SAPAuth.schedInstance) {
      const username = process.env.SAP_SCHED_USERNAME;
      const password = process.env.SAP_SCHED_PASSWORD;
      if (!username || !password) {
        throw new Error('Scheduling agreement SAP credentials not configured (SAP_SCHED_USERNAME/SAP_SCHED_PASSWORD)');
      }
      SAPAuth.schedInstance = new SAPAuth(username, password);
    }
    return SAPAuth.schedInstance;
  }

  private setupInterceptors(): void {
    this.axiosInstance.interceptors.request.use((config) => {
      console.log(`📤 SAP Request: ${config.method?.toUpperCase()} ${config.url}`);
      return config;
    });

    this.axiosInstance.interceptors.response.use(
      (response) => {
        console.log(`📥 SAP Response: ${response.status}`);
        return response;
      },
      (error) => {
        console.error(`❌ SAP Error: ${error.response?.status} - ${error.response?.statusText}`);
        return Promise.reject(scrubAxiosError(error));
      }
    );
  }

  getClient(): AxiosInstance {
    return this.axiosInstance;
  }

  /**
   * SAP OData V2 write operations (POST/PUT/DELETE) require a CSRF token
   * fetched via a preceding GET with "X-CSRF-Token: Fetch", tied to the
   * session cookie SAP returns alongside it. Basic auth alone (used for our
   * reads) is not enough for writes.
   */
  // csrfUrl lets callers fetch the token against a plain, GET-able entity set
  // (the default: the same url) - needed for OData Function Imports (actions
  // like PutawayOneItemWithSalesQuantity), which don't support a bare GET
  // with $top the way entity sets do.
  async postWithCsrf<T = any>(url: string, data: any, options: any = {}, csrfUrl: string = url): Promise<T> {
    // If-Match belongs to the write only - sent on this token fetch (a GET on
    // a whole entity set) SAP compares it against the set and answers 412,
    // which made every delivery quantity confirmation fail.
    const { 'If-Match': _ifMatch, ...fetchHeaders } = options.headers || {};
    const csrfResponse = await this.axiosInstance.get(csrfUrl, {
      params: { $top: 1 },
      headers: {
        ...fetchHeaders,
        'X-CSRF-Token': 'Fetch'
      }
    });

    const token = csrfResponse.headers['x-csrf-token'];
    const setCookie = csrfResponse.headers['set-cookie'] as string[] | undefined;
    const cookie = (setCookie || []).map((c) => c.split(';')[0]).join('; ');

    if (!token) {
      throw new Error('SAP did not return a CSRF token - this write operation may not be authorized for this technical user/communication scenario');
    }

    const response = await this.axiosInstance.post<T>(url, data, {
      ...options,
      headers: {
        ...(options.headers || {}),
        'X-CSRF-Token': token,
        ...(cookie ? { Cookie: cookie } : {})
      }
    });

    return response.data;
  }
}
