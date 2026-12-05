import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import cookieParser from 'cookie-parser';
import { ENV } from './config/env.js';
import { connectDB } from './config/db.js';
import { notFound, errorHandler } from './middleware/error.middleware.js';
import { apiRateLimiter } from './middleware/rateLimiter.middleware.js';
import { getSecurityHeaderOptions } from './config/securityHeaders.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Route Imports
import authRoutes from './routes/auth.routes.js';
import productRoutes from './routes/product.routes.js';
import brandRoutes from './routes/brand.routes.js';
import categoryRoutes from './routes/category.routes.js';
import orderRoutes from './routes/order.routes.js';
import paymentRoutes from './routes/payment.routes.js';
import reviewRoutes from './routes/review.routes.js';
import couponRoutes from './routes/coupon.routes.js';
import wishlistRoutes from './routes/wishlist.routes.js';
import bannerRoutes from './routes/banner.routes.js';
import settingsRoutes from './routes/settings.routes.js';
import adminRoutes from './routes/admin.routes.js';
import blogRoutes from './routes/blog.routes.js';
import adminBlogRoutes from './routes/adminBlog.routes.js';
import userRoutes from './routes/user.routes.js';
import contactRoutes from './routes/contact.routes.js';
import seoRoutes from './routes/seo.routes.js';
import messageRoutes from './routes/message.routes.js';
import adminMessageRoutes from './routes/adminMessage.routes.js';
import { initSocketIO } from './socket/index.js';

const app = express();

// Trust reverse proxy (Render, Cloudflare, etc.) so express-rate-limit can accurately detect client IP
app.set('trust proxy', 1);

// Security Middlewares (NP-SEC-18: Strict CSP, CORP, COOP, Referrer Policy)
app.use(helmet(getSecurityHeaderOptions()));

// NP-SEC-02: Strict CORS origin whitelist configuration
const rawOrigins = [
  ENV.CLIENT_URL,
  ENV.SITE_URL,
  ...(ENV.NODE_ENV !== 'production'
    ? [
        'http://localhost:5173',
        'http://localhost:3000',
        'http://127.0.0.1:5173',
        'http://127.0.0.1:3000',
      ]
    : []),
].filter(Boolean);

const allowedOrigins = Array.from(
  new Set(
    rawOrigins.flatMap((url) => {
      const clean = url.trim().replace(/\/+$/, '');
      const variants = [clean];
      if (/^https?:\/\/nepalprotein\.com$/i.test(clean)) {
        variants.push('https://www.nepalprotein.com');
      } else if (/^https?:\/\/www\.nepalprotein\.com$/i.test(clean)) {
        variants.push('https://nepalprotein.com');
      }
      return variants;
    })
  )
);

const corsOptions = {
  origin: (origin, callback) => {
    // Allow requests with no origin (like mobile apps, curl, Postman, server-to-server)
    if (!origin) {
      return callback(null, true);
    }

    // Check if origin is in whitelist
    if (allowedOrigins.includes(origin)) {
      return callback(null, true);
    }

    // In non-production, permit local developer tooling on any local port
    if (ENV.NODE_ENV !== 'production') {
      if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
        return callback(null, true);
      }
    }

    // Reject all unlisted origins safely (omit Access-Control-Allow-Origin header)
    return callback(null, false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept'],
};

app.use(cors(corsOptions));

// Request Parsers
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(cookieParser());

// Development Logger
if (ENV.NODE_ENV === 'development') {
  app.use(morgan('dev'));
}

// Global API Rate Limiter
app.use('/api', apiRateLimiter);

// Health Check API
app.get('/api/health', (req, res) => {
  res.status(200).json({
    status: 'OK',
    timestamp: new Date(),
    service: 'Nepal Protein E-Commerce Engine',
    environment: ENV.NODE_ENV,
  });
});

// Mount Resource Routes
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/products', productRoutes);
app.use('/api/brands', brandRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/coupons', couponRoutes);
app.use('/api/wishlist', wishlistRoutes);
app.use('/api/banners', bannerRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/blog', blogRoutes);
app.use('/api/admin/blog', adminBlogRoutes);
app.use('/api/contact', contactRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/admin/messages', adminMessageRoutes);

// SEO Endpoints (Dynamic Sitemap & Robots.txt)
app.use('/', seoRoutes);
app.use('/api', seoRoutes);

// Production Static Serving
if (ENV.NODE_ENV === 'production') {
  const frontendDistPath = path.resolve(__dirname, '../../frontend/dist');
  app.use(express.static(frontendDistPath));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/socket.io')) {
      return next();
    }
    res.sendFile(path.join(frontendDistPath, 'index.html'));
  });
}

// Error Handling Middleware
app.use(notFound);
app.use(errorHandler);

// Start Server
const startServer = async () => {
  await connectDB();

  const httpServer = http.createServer(app);
  const io = initSocketIO(httpServer, corsOptions);

  httpServer.listen(ENV.PORT, () => {
    console.log(`\n======================================================`);
    console.log(`🚀 Nepal Protein Backend Server running on http://localhost:${ENV.PORT}`);
    console.log(`🔌 Socket.IO real-time messaging active`);
    console.log(`🛡️  Environment: ${ENV.NODE_ENV}`);
    console.log(`📦 Client URL: ${ENV.CLIENT_URL}`);
    console.log(`======================================================\n`);
  });

  // Graceful shutdown
  const handleExit = () => {
    io.close(() => {
      httpServer.close(() => {
        console.log('Server closed gracefully.');
        process.exit(0);
      });
    });
  };

  process.on('SIGTERM', handleExit);
  process.on('SIGINT', handleExit);
};

startServer();

export default app;
