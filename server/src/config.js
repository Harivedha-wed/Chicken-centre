import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  PORT: z.coerce.number().default(4000),
  CORS_ORIGINS: z.string().default('http://localhost:5173,http://localhost:5174'),
  UPI_ID: z.string().default(''),
  BANK_DETAILS: z.string().default(''),
  BUSINESS_NAME: z.string().default('Chicken Centre'),
  BUSINESS_PHONE: z.string().default(''),
  BUSINESS_WHATSAPP: z.string().default(''),
  BUSINESS_ADDRESS: z.string().default(''),
  BUSINESS_HOURS: z.string().default(''),
  DELIVERY_FEE: z.coerce.number().default(40),
  FREE_DELIVERY_ABOVE: z.coerce.number().default(500),
  ADMIN_EMAIL: z.string().email().optional(),
  ADMIN_PASSWORD: z.string().min(8).optional(),
});

export const env = schema.parse(process.env);