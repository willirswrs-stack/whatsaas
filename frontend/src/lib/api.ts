import axios, { AxiosInstance, AxiosError, InternalAxiosRequestConfig } from 'axios';

// P2-3 (auditoria) — RISCO CONHECIDO E ACEITO por ora: access/refresh
// tokens vivem em localStorage (legiveis por qualquer XSS). A migracao
// completa pra cookie httpOnly exige reescrever login, login social,
// socket e este interceptor, com teste de sessao ponta a ponta — fica
// como pendencia declarada (ver correcoes-p1p2-2026-12-20.md). Mitigacao
// ja ativa no backend: refresh com ROTACAO + deteccao de reuso (P1-8),
// que revoga a familia inteira se um refresh token roubado for reusado.
const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3333/api/v1';

// Criar instância do axios
const api: AxiosInstance = axios.create({
    baseURL: API_BASE_URL,
    timeout: 30000,
});

// Interceptor para adicionar token JWT
api.interceptors.request.use(
    (config: InternalAxiosRequestConfig) => {
        const token = typeof window !== 'undefined' ? localStorage.getItem('accessToken') : null;
        if (token && config.headers) {
            config.headers.Authorization = `Bearer ${token}`;
        }
        return config;
    },
    (error: AxiosError) => {
        return Promise.reject(error);
    }
);

// Interceptor para tratar respostas e erros
api.interceptors.response.use(
    (response) => response,
    async (error: AxiosError) => {
        const originalRequest = error.config as InternalAxiosRequestConfig & { _retry?: boolean };

        // Se receber 401 e não for retry, tentar refresh token
        if (error.response?.status === 401 && !originalRequest._retry) {
            originalRequest._retry = true;

            try {
                const refreshToken = localStorage.getItem('refreshToken');
                if (refreshToken) {
                    const response = await axios.post(`${API_BASE_URL}/auth/refresh`, {
                        refreshToken,
                    });

                    const { accessToken } = response.data;
                    localStorage.setItem('accessToken', accessToken);

                    if (originalRequest.headers) {
                        originalRequest.headers.Authorization = `Bearer ${accessToken}`;
                    }
                    return api(originalRequest);
                }
            } catch (refreshError) {
                // Refresh falhou, limpar tokens e redirecionar
                localStorage.removeItem('accessToken');
                localStorage.removeItem('refreshToken');
                if (typeof window !== 'undefined') {
                    window.location.href = '/login';
                }
            }
        }

        return Promise.reject(error);
    }
);

export default api;

// Tipos de resposta comuns
export interface ApiResponse<T> {
    data: T;
    message?: string;
}

export interface PaginatedResponse<T> {
    data: T[];
    total: number;
    page: number;
    limit: number;
}

// Helper para tratar erros
export const getErrorMessage = (error: unknown): string => {
    if (axios.isAxiosError(error)) {
        const data = error.response?.data;
        const msg = data?.message || data?.error?.message || error.message || 'Erro desconhecido';
        return Array.isArray(msg) ? msg[0] : msg;
    }
    if (error instanceof Error) {
        return error.message;
    }
    return 'Erro desconhecido';
};
