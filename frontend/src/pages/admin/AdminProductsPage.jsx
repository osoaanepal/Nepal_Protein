import React, { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Plus, Edit2, Trash2, Search, AlertTriangle, ArrowUpDown, X } from 'lucide-react';
import api from '../../services/api';
import { formatNpr } from '../../utils/currency';
import { AdminPagination } from '../../components/admin/AdminPagination';

const STATUS_TABS = [
  { key: 'all', label: 'All Products' },
  { key: 'published', label: 'Published' },
  { key: 'draft', label: 'Draft' },
  { key: 'archived', label: 'Archived' },
];

const SORT_OPTIONS = [
  { value: 'newest', label: 'Newest First' },
  { value: 'name-asc', label: 'Name (A–Z)' },
  { value: 'name-desc', label: 'Name (Z–A)' },
  { value: 'price-asc', label: 'Price: Low to High' },
  { value: 'price-desc', label: 'Price: High to Low' },
  { value: 'popular', label: 'Best Selling' },
];

const VALID_STATUS_KEYS = new Set(STATUS_TABS.map((t) => t.key));
const VALID_SORT_KEYS = new Set(SORT_OPTIONS.map((o) => o.value));

const STATUS_STYLES = {
  published: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  draft: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  archived: 'bg-slate-800 text-slate-300 border-slate-700',
};

export const AdminProductsPage = () => {
  const [searchParams, setSearchParams] = useSearchParams();

  const initialStatus = searchParams.get('status');
  const initialSort = searchParams.get('sortBy');
  const initialPage = parseInt(searchParams.get('page') || '1', 10);

  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');
  const [updatingStatusId, setUpdatingStatusId] = useState(null);

  const [statusFilter, setStatusFilter] = useState(VALID_STATUS_KEYS.has(initialStatus) ? initialStatus : 'all');
  const [sortBy, setSortBy] = useState(VALID_SORT_KEYS.has(initialSort) ? initialSort : 'newest');
  const [keyword, setKeyword] = useState(searchParams.get('keyword') || '');
  const [inStockFilter, setInStockFilter] = useState(searchParams.get('inStock') || '');
  const [page, setPage] = useState(Number.isFinite(initialPage) && initialPage > 0 ? initialPage : 1);

  const [pagination, setPagination] = useState({ page: 1, pages: 1, total: 0 });
  const [statusCounts, setStatusCounts] = useState({ all: 0, published: 0, draft: 0, archived: 0 });

  useEffect(() => {
    const nextParams = new URLSearchParams();
    if (statusFilter !== 'all') nextParams.set('status', statusFilter);
    if (sortBy !== 'newest') nextParams.set('sortBy', sortBy);
    if (keyword.trim()) nextParams.set('keyword', keyword.trim());
    if (inStockFilter) nextParams.set('inStock', inStockFilter);
    if (page > 1) nextParams.set('page', String(page));
    setSearchParams(nextParams, { replace: true });
  }, [statusFilter, sortBy, keyword, inStockFilter, page, setSearchParams]);

  const fetchProducts = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const params = new URLSearchParams({
        status: statusFilter,
        sortBy,
        page: String(page),
        limit: '15',
        includeStatusCounts: 'true',
      });
      if (keyword.trim()) params.set('keyword', keyword.trim());
      if (inStockFilter) params.set('inStock', inStockFilter);

      const res = await api.get(`/products?${params.toString()}`);
      setProducts(res.data.products || []);
      setPagination(res.data.pagination || { page: 1, pages: 1, total: 0 });
      if (res.data.statusCounts) {
        setStatusCounts(res.data.statusCounts);
      }
    } catch (err) {
      console.error('Failed to load products:', err);
      setErrorMsg(err.customMessage || 'Failed to load products.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, sortBy, keyword, inStockFilter, page]);

  useEffect(() => {
    fetchProducts();
  }, [fetchProducts]);

  useEffect(() => {
    if (!noticeMsg) return;
    const timer = setTimeout(() => setNoticeMsg(''), 3000);
    return () => clearTimeout(timer);
  }, [noticeMsg]);

  const handleStatusTabChange = (nextStatus) => {
    if (nextStatus === statusFilter) return;
    setStatusFilter(nextStatus);
    setPage(1);
  };

  const handleKeywordChange = (value) => {
    setKeyword(value);
    setPage(1);
  };

  const handleSortChange = (nextSort) => {
    setSortBy(nextSort);
    setPage(1);
  };

  const handleQuickStatusChange = async (product, nextStatus) => {
    if (!nextStatus || nextStatus === product.status) return;
    setUpdatingStatusId(product._id);
    setErrorMsg('');
    try {
      await api.put(`/products/${product._id}`, { status: nextStatus });
      setNoticeMsg(`"${product.name}" moved to ${nextStatus}.`);
      if (statusFilter !== 'all' && nextStatus !== statusFilter && products.length === 1 && page > 1) {
        setPage((p) => p - 1);
      } else {
        await fetchProducts();
      }
    } catch (err) {
      setErrorMsg(err.customMessage || 'Failed to update product status.');
    } finally {
      setUpdatingStatusId(null);
    }
  };

  const handleDelete = async (id, name) => {
    if (!window.confirm(`Are you sure you want to delete product "${name}"? This action cannot be undone.`)) {
      return;
    }

    setErrorMsg('');
    try {
      await api.delete(`/products/${id}`);
      setNoticeMsg(`"${name}" deleted.`);
      if (products.length === 1 && page > 1) {
        setPage((p) => p - 1);
      } else {
        await fetchProducts();
      }
    } catch (err) {
      setErrorMsg(err.customMessage || 'Failed to delete product');
    }
  };

  return (
    <div className="space-y-6">
      
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black text-white">Product Catalog</h1>
          <p className="text-xs text-slate-400 mt-1">Manage supplements, inventory stock levels, and variants</p>
        </div>

        <Link
          to="/admin/products/new"
          className="px-5 py-2.5 bg-orange-500 hover:bg-orange-600 text-white font-bold text-xs rounded-xl shadow-lg flex items-center justify-center gap-2 transition active:scale-95"
        >
          <Plus className="w-4 h-4" />
          <span>Add New Product</span>
        </Link>
      </div>

      {/* Feedback Banner */}
      {errorMsg && (
        <div className="px-4 py-3 bg-rose-500/10 border border-rose-500/30 rounded-xl text-xs text-rose-300 flex items-center justify-between gap-3">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg('')} className="text-rose-300 hover:text-white" aria-label="Dismiss error">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {noticeMsg && !errorMsg && (
        <div className="px-4 py-3 bg-emerald-500/10 border border-emerald-500/30 rounded-xl text-xs text-emerald-300 flex items-center justify-between gap-3">
          <span>{noticeMsg}</span>
          <button type="button" onClick={() => setNoticeMsg('')} className="text-emerald-300 hover:text-white" aria-label="Dismiss notice">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Search & Sort Controls */}
      <div className="flex flex-col md:flex-row gap-3">
        <div className="flex-1 p-3.5 bg-slate-900 border border-slate-800 rounded-2xl flex items-center gap-3">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            type="text"
            placeholder="Search by product name, SKU, or tags..."
            value={keyword}
            onChange={(e) => handleKeywordChange(e.target.value)}
            className="w-full bg-transparent text-xs text-white placeholder-slate-400 focus:outline-none"
          />
          {keyword && (
            <button
              type="button"
              onClick={() => handleKeywordChange('')}
              className="text-slate-400 hover:text-white transition"
              title="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          {inStockFilter === 'low' && (
            <button
              type="button"
              onClick={() => { setInStockFilter(''); setPage(1); }}
              className="px-3 py-3 bg-rose-500/15 border border-rose-500/30 text-rose-300 rounded-2xl text-xs font-bold flex items-center gap-1.5 hover:bg-rose-500/25 transition whitespace-nowrap"
              title="Clear low stock filter"
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>Low Stock</span>
              <X className="w-3.5 h-3.5" />
            </button>
          )}

          <div className="px-3.5 py-3 bg-slate-900 border border-slate-800 rounded-2xl flex items-center gap-2 w-full md:w-auto">
            <ArrowUpDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <select
              aria-label="Sort products"
              value={sortBy}
              onChange={(e) => handleSortChange(e.target.value)}
              className="bg-transparent text-xs font-medium text-white focus:outline-none cursor-pointer w-full md:w-auto"
            >
              {SORT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value} className="bg-slate-900 text-white">
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Product Status Filter Tabs */}
      <div
        role="tablist"
        aria-label="Product status filter"
        className="p-1.5 bg-slate-900 border border-slate-800 rounded-2xl flex items-center gap-1.5 overflow-x-auto"
      >
        {STATUS_TABS.map((tab) => {
          const isActive = statusFilter === tab.key;
          const count = statusCounts[tab.key] ?? 0;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => handleStatusTabChange(tab.key)}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition whitespace-nowrap shrink-0 ${
                isActive
                  ? 'bg-orange-500 text-white shadow-sm'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800/80'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`px-1.5 py-0.5 rounded-md text-[10px] font-extrabold ${
                  isActive ? 'bg-white/20 text-white' : 'bg-slate-800 text-slate-300'
                }`}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Products Table */}
      <div className="bg-slate-900 border border-slate-800 rounded-3xl overflow-hidden shadow-xl">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs min-w-[720px]">
            <thead className="bg-slate-950 text-white uppercase font-bold border-b border-slate-800">
              <tr>
                <th className="p-4">Product</th>
                <th className="p-4">SKU</th>
                <th className="p-4">Brand</th>
                <th className="p-4">Category</th>
                <th className="p-4">Price (NPR)</th>
                <th className="p-4">Stock</th>
                <th className="p-4">Status</th>
                <th className="p-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80 text-slate-300">
              {loading ? (
                <tr>
                  <td colSpan="8" className="p-8 text-center text-slate-400">Loading catalog items...</td>
                </tr>
              ) : products.length === 0 ? (
                <tr>
                  <td colSpan="8" className="p-8 text-center text-slate-400">
                    No {statusFilter === 'all' ? '' : `${statusFilter} `}products found.
                  </td>
                </tr>
              ) : (
                products.map((p) => {
                  const isLowStock = p.stock <= p.lowStockThreshold;
                  const statusClass = STATUS_STYLES[p.status] || STATUS_STYLES.archived;
                  return (
                    <tr key={p._id} className="hover:bg-slate-800/40 transition">
                      <td className="p-4">
                        <div className="flex items-center gap-3">
                          <img
                            src={p.images?.[0]?.url || 'https://images.unsplash.com/photo-1593095948071-474c5cc2989d?w=100&auto=format&fit=crop&q=80'}
                            alt=""
                            className="w-10 h-10 object-cover rounded-lg bg-slate-950 shrink-0"
                          />
                          <div>
                            <span className="font-bold text-white block line-clamp-1">{p.name}</span>
                            {p.subCategory && <span className="text-[10px] text-orange-400">{p.subCategory}</span>}
                          </div>
                        </div>
                      </td>
                      <td className="p-4 font-mono text-[11px] text-slate-400">{p.sku}</td>
                      <td className="p-4">
                        <span className="px-2 py-0.5 rounded-full bg-slate-800 text-[10px] font-bold text-orange-400 border border-slate-700">
                          {p.brand?.name || 'OSOAA'}
                        </span>
                      </td>
                      <td className="p-4 text-slate-200">{p.category?.name || '-'}</td>
                      <td className="p-4 font-bold text-white">{formatNpr(p.price)}</td>
                      <td className="p-4">
                        <span className={`inline-flex items-center gap-1 font-bold ${
                          isLowStock ? 'text-rose-400' : 'text-emerald-400'
                        }`}>
                          {isLowStock && <AlertTriangle className="w-3 h-3" />}
                          {p.stock} units
                        </span>
                      </td>
                      <td className="p-4">
                        <select
                          aria-label={`Change status for ${p.name}`}
                          value={p.status}
                          disabled={updatingStatusId === p._id}
                          onChange={(e) => handleQuickStatusChange(p, e.target.value)}
                          className={`px-2.5 py-1 rounded-full text-[10px] font-bold uppercase border cursor-pointer focus:outline-none disabled:opacity-50 ${statusClass}`}
                        >
                          <option value="published" className="bg-slate-900 text-emerald-300">Published</option>
                          <option value="draft" className="bg-slate-900 text-amber-300">Draft</option>
                          <option value="archived" className="bg-slate-900 text-slate-300">Archived</option>
                        </select>
                      </td>
                      <td className="p-4 text-right">
                        <div className="flex items-center justify-end gap-2">
                          <Link
                            to={`/admin/products/edit/${p._id}`}
                            className="p-1.5 bg-orange-500/10 hover:bg-orange-500 hover:text-white text-orange-400 rounded-lg transition"
                            title="Edit Product"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </Link>
                          <button
                            onClick={() => handleDelete(p._id, p.name)}
                            className="p-1.5 bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 rounded-lg transition"
                            title="Delete Product"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Controls */}
        <AdminPagination
          currentPage={pagination.page || page}
          totalPages={pagination.pages || 1}
          totalItems={pagination.total}
          itemsPerPage={15}
          unitLabel="products"
          onPageChange={(newPage) => setPage(newPage)}
        />
      </div>

    </div>
  );
};
