import http from 'http';
import express from 'express';
import cookieParser from 'cookie-parser';
import mongoose from 'mongoose';
import { Product } from '../models/Product.js';
import { User } from '../models/User.js';
import { authService } from '../services/auth.service.js';
import productRoutes from '../routes/product.routes.js';
import { notFound, errorHandler } from '../middleware/error.middleware.js';

console.log('====================================================');
console.log('Nepal Protein Product Status Filters & Auth Tests');
console.log('====================================================');

let passedTests = 0;
let totalTests = 0;

function assert(condition, message) {
  totalTests++;
  if (condition) {
    console.log(`[PASS] ${message}`);
    passedTests++;
  } else {
    console.error(`[FAIL] ${message}`);
    process.exitCode = 1;
  }
}

function matchesCondition(value, cond) {
  if (cond && typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof RegExp)) {
    if ('$regex' in cond) {
      const re = new RegExp(cond.$regex, cond.$options || '');
      return re.test(String(value || ''));
    }
    if ('$in' in cond) {
      return cond.$in.some((item) => {
        if (item instanceof RegExp) {
          return Array.isArray(value) ? value.some((v) => item.test(String(v))) : item.test(String(value));
        }
        return String(value) === String(item);
      });
    }
    if ('$gt' in cond) return Number(value) > Number(cond.$gt);
    if ('$gte' in cond && Number(value) < Number(cond.$gte)) return false;
    if ('$lte' in cond && Number(value) > Number(cond.$lte)) return false;
    return true;
  }
  return value === cond;
}

function matchesQuery(doc, query = {}) {
  for (const [key, val] of Object.entries(query)) {
    if (key === '$or') {
      if (!val.some((branch) => matchesQuery(doc, branch))) return false;
      continue;
    }
    if (key === '$expr' && val.$lte) {
      if (!(Number(doc.stock) <= Number(doc.lowStockThreshold))) return false;
      continue;
    }
    if (!matchesCondition(doc[key], val)) return false;
  }
  return true;
}

async function runTests() {
  const adminId = new mongoose.Types.ObjectId().toString();
  const customerId = new mongoose.Types.ObjectId().toString();

  const mockUsers = {
    [adminId]: {
      _id: adminId,
      name: 'Nepal Protein Admin',
      email: 'admin@nepalprotein.com',
      role: 'admin',
      isActive: true,
      emailVerified: true,
      changedPasswordAfter: () => false,
    },
    [customerId]: {
      _id: customerId,
      name: 'Regular Customer',
      email: 'customer@nepalprotein.com',
      role: 'customer',
      isActive: true,
      emailVerified: true,
      changedPasswordAfter: () => false,
    },
  };

  const now = Date.now();
  const productsStore = [
    {
      _id: new mongoose.Types.ObjectId().toString(),
      name: 'Alpha Whey Isolate',
      slug: 'alpha-whey-isolate',
      sku: 'NP-001',
      price: 8500,
      stock: 20,
      lowStockThreshold: 5,
      soldCount: 50,
      status: 'published',
      tags: ['whey', 'protein'],
      createdAt: new Date(now - 5000),
    },
    {
      _id: new mongoose.Types.ObjectId().toString(),
      name: 'Beta Whey Concentrate',
      slug: 'beta-whey-concentrate',
      sku: 'NP-002',
      price: 5200,
      stock: 15,
      lowStockThreshold: 5,
      soldCount: 80,
      status: 'published',
      tags: ['whey', 'mass'],
      createdAt: new Date(now - 4000),
    },
    {
      _id: new mongoose.Types.ObjectId().toString(),
      name: 'Gamma Creatine Monohydrate',
      slug: 'gamma-creatine',
      sku: 'NP-003',
      price: 2900,
      stock: 3,
      lowStockThreshold: 5,
      soldCount: 120,
      status: 'published',
      tags: ['creatine'],
      createdAt: new Date(now - 3000),
    },
    {
      _id: new mongoose.Types.ObjectId().toString(),
      name: 'Delta Whey Hydrolyzed Draft',
      slug: 'delta-whey-draft',
      sku: 'NP-004',
      price: 9800,
      stock: 10,
      lowStockThreshold: 5,
      soldCount: 0,
      status: 'draft',
      tags: ['whey', 'draft'],
      createdAt: new Date(now - 2000),
    },
    {
      _id: new mongoose.Types.ObjectId().toString(),
      name: 'Epsilon BCAA Draft',
      slug: 'epsilon-bcaa-draft',
      sku: 'NP-005',
      price: 3400,
      stock: 12,
      lowStockThreshold: 5,
      soldCount: 0,
      status: 'draft',
      tags: ['bcaa'],
      createdAt: new Date(now - 1000),
    },
    {
      _id: new mongoose.Types.ObjectId().toString(),
      name: 'Zeta Legacy Whey Archived',
      slug: 'zeta-whey-archived',
      sku: 'NP-006',
      price: 4100,
      stock: 0,
      lowStockThreshold: 5,
      soldCount: 25,
      status: 'archived',
      tags: ['whey', 'old'],
      createdAt: new Date(now - 6000),
    },
  ];

  // Save original Mongoose methods to restore cleanly in finally
  const origUserFindById = User.findById;
  const origProductFind = Product.find;
  const origProductFindOne = Product.findOne;
  const origProductFindById = Product.findById;
  const origProductCountDocuments = Product.countDocuments;
  const origProductAggregate = Product.aggregate;

  User.findById = (id) => {
    const p = Promise.resolve(mockUsers[String(id)] || null);
    p.select = () => p;
    return p;
  };

  Product.find = (query) => {
    let items = productsStore.filter((p) => matchesQuery(p, query)).map((p) => ({ ...p }));
    const chain = {
      _sort: { createdAt: -1 },
      _skip: 0,
      _limit: 100,
      populate() { return chain; },
      sort(sortObj) { chain._sort = sortObj; return chain; },
      skip(n) { chain._skip = n; return chain; },
      limit(n) { chain._limit = n; return chain; },
      async lean() {
        const [[field, dir]] = Object.entries(chain._sort);
        items.sort((a, b) => {
          const av = a[field];
          const bv = b[field];
          if (av < bv) return -1 * dir;
          if (av > bv) return 1 * dir;
          return 0;
        });
        return items.slice(chain._skip, chain._skip + chain._limit);
      },
    };
    return chain;
  };

  Product.countDocuments = async (query) => productsStore.filter((p) => matchesQuery(p, query)).length;

  Product.aggregate = async (pipeline) => {
    const matchStage = pipeline.find((s) => s.$match)?.$match || {};
    const matched = productsStore.filter((p) => matchesQuery(p, matchStage));
    const grouped = new Map();
    for (const p of matched) {
      grouped.set(p.status, (grouped.get(p.status) || 0) + 1);
    }
    return Array.from(grouped.entries()).map(([status, count]) => ({ _id: status, count }));
  };

  const attachSave = (doc) => ({
    ...doc,
    populate() { return this; },
    async save() {
      const idx = productsStore.findIndex((x) => x._id === doc._id);
      if (idx !== -1) {
        productsStore[idx] = {
          ...productsStore[idx],
          ...this,
        };
        delete productsStore[idx].populate;
        delete productsStore[idx].save;
      }
      return this;
    },
  });

  Product.findOne = (query) => {
    const found = productsStore.find((p) => matchesQuery(p, query));
    if (!found) {
      const empty = Promise.resolve(null);
      empty.populate = () => empty;
      return empty;
    }
    const wrapped = Promise.resolve({ ...found });
    wrapped.populate = () => wrapped;
    return wrapped;
  };

  Product.findById = async (id) => {
    const found = productsStore.find((p) => p._id === String(id));
    return found ? attachSave(found) : null;
  };

  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/products', productRoutes);
  app.use(notFound);
  app.use(errorHandler);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const adminToken = authService.generateToken(mockUsers[adminId]);
  const customerToken = authService.generateToken(mockUsers[customerId]);

  const request = async (path, { method = 'GET', token, body } = {}) => {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json();
    return { status: res.status, data };
  };

  try {
    // 1. Admin All Products + statusCounts
    const allRes = await request('/api/products?status=all&includeStatusCounts=true', { token: adminToken });
    assert(allRes.status === 200, 'Admin GET /api/products?status=all returns 200');
    assert(allRes.data.products.length === 6, 'All Products returns all 6 products');
    assert(
      allRes.data.statusCounts &&
        allRes.data.statusCounts.all === 6 &&
        allRes.data.statusCounts.published === 3 &&
        allRes.data.statusCounts.draft === 2 &&
        allRes.data.statusCounts.archived === 1,
      'statusCounts reports accurate DB counts (all=6, published=3, draft=2, archived=1)'
    );

    // 2. Published filter
    const pubRes = await request('/api/products?status=published&includeStatusCounts=true', { token: adminToken });
    assert(
      pubRes.status === 200 &&
        pubRes.data.products.length === 3 &&
        pubRes.data.products.every((p) => p.status === 'published'),
      'Published filter returns only published products (3)'
    );

    // 3. Draft filter
    const draftRes = await request('/api/products?status=draft&includeStatusCounts=true', { token: adminToken });
    assert(
      draftRes.status === 200 &&
        draftRes.data.products.length === 2 &&
        draftRes.data.products.every((p) => p.status === 'draft'),
      'Draft filter returns only draft products (2)'
    );

    // 4. Archived filter
    const archRes = await request('/api/products?status=archived&includeStatusCounts=true', { token: adminToken });
    assert(
      archRes.status === 200 &&
        archRes.data.products.length === 1 &&
        archRes.data.products.every((p) => p.status === 'archived'),
      'Archived filter returns only archived products (1)'
    );

    // 5. Search combined with status filter & dynamic counts
    const searchAllRes = await request('/api/products?status=all&keyword=whey&includeStatusCounts=true', { token: adminToken });
    assert(
      searchAllRes.data.products.length === 4 &&
        searchAllRes.data.statusCounts.all === 4 &&
        searchAllRes.data.statusCounts.published === 2 &&
        searchAllRes.data.statusCounts.draft === 1 &&
        searchAllRes.data.statusCounts.archived === 1,
      'Keyword "whey" updates statusCounts accurately (all=4, pub=2, draft=1, arch=1)'
    );

    const searchDraftRes = await request('/api/products?status=draft&keyword=whey&includeStatusCounts=true', { token: adminToken });
    assert(
      searchDraftRes.data.products.length === 1 &&
        searchDraftRes.data.products[0].sku === 'NP-004' &&
        searchDraftRes.data.statusCounts.all === 4,
      'Search "whey" + Draft filter returns matching draft item while keeping full search counts'
    );

    // 6. Sorting within status filter
    const sortPriceAscRes = await request('/api/products?status=published&sortBy=price-asc', { token: adminToken });
    assert(
      sortPriceAscRes.data.products.map((p) => p.price).join(',') === '2900,5200,8500',
      'sortBy=price-asc works inside Published status filter'
    );

    const sortNameDescRes = await request('/api/products?status=all&sortBy=name-desc', { token: adminToken });
    assert(
      sortNameDescRes.data.products[0].name === 'Zeta Legacy Whey Archived',
      'sortBy=name-desc works inside All Products filter'
    );

    // 7. Pagination per filter
    const page1Res = await request('/api/products?status=published&sortBy=price-asc&page=1&limit=2', { token: adminToken });
    const page2Res = await request('/api/products?status=published&sortBy=price-asc&page=2&limit=2', { token: adminToken });
    assert(
      page1Res.data.products.length === 2 &&
        page2Res.data.products.length === 1 &&
        page2Res.data.products[0].price === 8500 &&
        page2Res.data.pagination.totalItems === 3 &&
        page2Res.data.pagination.totalPages === 2,
      'Pagination works independently on Published filter (limit=2 -> 2 pages)'
    );

    // 8. Low-stock filter still works for Admin Dashboard link
    const lowStockRes = await request('/api/products?status=all&inStock=low&includeStatusCounts=true', { token: adminToken });
    assert(
      lowStockRes.status === 200 &&
        lowStockRes.data.products.length === 2 &&
        lowStockRes.data.statusCounts.published === 1 &&
        lowStockRes.data.statusCounts.archived === 1,
      'Admin low-stock filter works alongside status filter and counts'
    );

    // 9. Quick status update (publish draft -> published, archive -> archived) updates counts
    const draftProductId = productsStore[3]._id; // Delta Whey Hydrolyzed Draft
    const publishRes = await request(`/api/products/${draftProductId}`, {
      method: 'PUT',
      token: adminToken,
      body: { status: 'published' },
    });
    assert(publishRes.status === 200 && publishRes.data.data.status === 'published', 'Admin can publish draft product');

    const afterPublishCounts = await request('/api/products?status=all&includeStatusCounts=true', { token: adminToken });
    assert(
      afterPublishCounts.data.statusCounts.published === 4 && afterPublishCounts.data.statusCounts.draft === 1,
      'Publishing draft immediately updates statusCounts (published=4, draft=1)'
    );

    const archiveRes = await request(`/api/products/${draftProductId}`, {
      method: 'PUT',
      token: adminToken,
      body: { status: 'archived' },
    });
    assert(archiveRes.status === 200 && archiveRes.data.data.status === 'archived', 'Admin can archive product');

    const afterArchiveCounts = await request('/api/products?status=archived&includeStatusCounts=true', { token: adminToken });
    assert(
      afterArchiveCounts.data.products.length === 2 && afterArchiveCounts.data.statusCounts.archived === 2,
      'Archived product moves to Archived filter immediately (archived=2)'
    );

    // 10. Invalid status validation
    const invalidFilterRes = await request('/api/products?status=invalid_tab', { token: adminToken });
    assert(invalidFilterRes.status === 400, 'Invalid status filter parameter is rejected with 400');

    const invalidUpdateRes = await request(`/api/products/${draftProductId}`, {
      method: 'PUT',
      token: adminToken,
      body: { status: 'deleted_forever' },
    });
    assert(invalidUpdateRes.status === 400, 'Invalid product status update is rejected with 400');

    // 11. Non-admin & public security isolation
    const guestAllRes = await request('/api/products?status=all&includeStatusCounts=true');
    assert(
      guestAllRes.status === 200 &&
        guestAllRes.data.products.length === 3 &&
        guestAllRes.data.products.every((p) => p.status === 'published') &&
        guestAllRes.data.statusCounts === undefined,
      'Guest caller requesting status=all only receives published products and no admin counts'
    );

    const customerDraftRes = await request('/api/products?status=draft&includeStatusCounts=true', { token: customerToken });
    assert(
      customerDraftRes.status === 200 &&
        customerDraftRes.data.products.every((p) => p.status === 'published') &&
        customerDraftRes.data.statusCounts === undefined,
      'Customer token requesting status=draft only receives published products'
    );

    // 12. Direct slug/ID lookup hides draft/archived from public/customers, allows admin
    const guestArchivedSlug = await request('/api/products/zeta-whey-archived');
    assert(guestArchivedSlug.status === 404, 'Guest cannot view archived product via slug (404)');

    const customerDraftSlug = await request('/api/products/epsilon-bcaa-draft', { token: customerToken });
    assert(customerDraftSlug.status === 404, 'Customer cannot view draft product via slug (404)');

    const adminDraftSlug = await request('/api/products/epsilon-bcaa-draft', { token: adminToken });
    assert(adminDraftSlug.status === 200, 'Admin can view draft product via slug/ID (200)');
  } finally {
    User.findById = origUserFindById;
    Product.find = origProductFind;
    Product.findOne = origProductFindOne;
    Product.findById = origProductFindById;
    Product.countDocuments = origProductCountDocuments;
    Product.aggregate = origProductAggregate;
    await new Promise((resolve) => server.close(resolve));
  }

  console.log('====================================================');
  console.log(`Summary: ${passedTests} / ${totalTests} tests passed successfully.`);
  console.log('====================================================');

  if (passedTests !== totalTests) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
