/* eslint-disable @typescript-eslint/unbound-method */
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { Types } from 'mongoose';
import type { Request, Response } from 'express';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { AcceptInviteDto } from './dto/accept-invite.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { UserStatus } from '../users/constants/user-status.constant.js';
import type { AuthenticatedRequest } from './types/auth-request.type.js';
import {
  ACCESS_TOKEN_COOKIE,
  REFRESH_TOKEN_COOKIE,
} from './constants/auth.constants.js';

describe('AuthController', () => {
  let controller: AuthController;
  let authService: jest.Mocked<AuthService>;

  const mockResponse = {
    cookie: jest.fn(),
    clearCookie: jest.fn(),
  } as unknown as Response;

  const mockRequest = {
    ip: '192.168.1.1',
    headers: { 'user-agent': 'Mozilla/5.0 TestBrowser' },
  } as unknown as Request;

  const acceptInviteDto: AcceptInviteDto = {
    token: 'test-plain-token',
    password: 'StrongP@ssw0rd!',
  };

  const loginDto: LoginDto = {
    email: 'employee@test.com',
    password: 'StrongP@ssw0rd!',
  };

  const loginResult = {
    accessToken: 'mock_access_token',
    refreshToken: 'mock_refresh_token',
    expiresIn: 900,
    user: {
      id: '507f1f77bcf86cd799439011',
      email: 'employee@test.com',
    },
    access: {
      hasCrmAccess: true,
      hasHrmsAccess: false,
      defaultRoute: '/crm' as const,
    },
  };

  const meResult = {
    id: '507f1f77bcf86cd799439011',
    email: 'employee@test.com',
    status: UserStatus.ACTIVE,
    roles: [
      {
        id: '60d5ecb8b392d7001f3e9a5b',
        key: 'sales-executive',
        name: 'Sales Executive',
      },
    ],
    permissions: ['leads.view'],
    access: {
      hasCrmAccess: true,
      hasHrmsAccess: false,
      defaultRoute: '/crm' as const,
    },
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const authServiceMock = {
      login: jest.fn().mockResolvedValue(loginResult),
      refresh: jest.fn(),
      acceptInvite: jest.fn().mockResolvedValue(loginResult),
      logout: jest.fn(),
      me: jest.fn().mockResolvedValue(meResult),
    };

    const configServiceMock = {
      get: jest.fn((key: string) => {
        if (key === 'cookie.secure') return true;
        if (key === 'cookie.domain') return 'example.com';
        return undefined;
      }),
      getOrThrow: jest.fn((key: string) => {
        if (key === 'jwt.refreshTokenExpiresIn') return '7d';
        return undefined;
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: authServiceMock },
        { provide: ConfigService, useValue: configServiceMock },
      ],
    }).compile();

    controller = module.get<AuthController>(AuthController);
    authService = module.get(AuthService);
  });

  describe('login', () => {
    it('delegates to authService.login, sets auth cookies, and returns user with access summary', async () => {
      const result = await controller.login(
        loginDto,
        mockRequest,
        mockResponse,
      );

      expect(authService.login).toHaveBeenCalledWith(loginDto, {
        ipAddress: '192.168.1.1',
        userAgent: 'Mozilla/5.0 TestBrowser',
      });

      expect(mockResponse.cookie).toHaveBeenCalledWith(
        ACCESS_TOKEN_COOKIE,
        'mock_access_token',
        expect.objectContaining({
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
          path: '/api',
          domain: 'example.com',
          maxAge: 900 * 1000,
        }),
      );

      expect(mockResponse.cookie).toHaveBeenCalledWith(
        REFRESH_TOKEN_COOKIE,
        'mock_refresh_token',
        expect.objectContaining({
          httpOnly: true,
          secure: true,
          sameSite: 'strict',
          path: '/api/v1/auth/refresh',
          domain: 'example.com',
          maxAge: 7 * 86400 * 1000,
        }),
      );

      expect(result).toEqual({
        success: true,
        data: {
          user: loginResult.user,
          access: loginResult.access,
          expiresIn: loginResult.expiresIn,
        },
      });
    });
  });

  describe('acceptInvite', () => {
    it('delegates to authService.acceptInvite with client metadata and sets auth cookies', async () => {
      const result = await controller.acceptInvite(
        acceptInviteDto,
        mockRequest,
        mockResponse,
      );

      expect(authService.acceptInvite).toHaveBeenCalledWith(acceptInviteDto, {
        ipAddress: '192.168.1.1',
        userAgent: 'Mozilla/5.0 TestBrowser',
      });

      expect(mockResponse.cookie).toHaveBeenCalledWith(
        ACCESS_TOKEN_COOKIE,
        'mock_access_token',
        expect.objectContaining({
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
          path: '/api',
          domain: 'example.com',
          maxAge: 900 * 1000,
        }),
      );

      expect(mockResponse.cookie).toHaveBeenCalledWith(
        REFRESH_TOKEN_COOKIE,
        'mock_refresh_token',
        expect.objectContaining({
          httpOnly: true,
          secure: true,
          sameSite: 'strict',
          path: '/api/v1/auth/refresh',
          domain: 'example.com',
          maxAge: 7 * 86400 * 1000,
        }),
      );

      expect(result).toEqual({
        success: true,
        data: {
          user: loginResult.user,
          access: loginResult.access,
          expiresIn: loginResult.expiresIn,
        },
      });
    });
  });

  describe('me', () => {
    it('delegates to authService.me with userId and returns profile with access summary', async () => {
      const userId = new Types.ObjectId('507f1f77bcf86cd799439011');
      const authReq = {
        user: {
          userId,
          email: 'employee@test.com',
        },
      } as unknown as AuthenticatedRequest;

      const result = await controller.me(authReq);

      expect(authService.me).toHaveBeenCalledWith(userId);
      expect(result).toEqual(meResult);
    });
  });
});
