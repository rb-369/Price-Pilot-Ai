const axios = require('axios');
const Integration = require('../models/Integration');
const logger = require('../config/logger');
const { normalizeShopDomain, connectShopify } = require('../controllers/integrationController');
const { shouldUseMockMode } = require('../services/adapters/shopifyAdapter');

jest.mock('axios');
jest.mock('../models/Integration');
jest.mock('../config/logger', () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
}));

function makeRes() {
    const res = {};
    res.status = jest.fn().mockReturnValue(res);
    res.json = jest.fn().mockReturnValue(res);
    return res;
}

describe('normalizeShopDomain', () => {
    test('converts Shopify Admin dashboard URLs to myshopify.com domain', () => {
        expect(normalizeShopDomain('https://admin.shopify.com/store/rudra-9zvh4hyv'))
            .toBe('rudra-9zvh4hyv.myshopify.com');
        expect(normalizeShopDomain('https://admin.shopify.com/store/rudra-9zvh4hyv/products?tab=all'))
            .toBe('rudra-9zvh4hyv.myshopify.com');
        expect(normalizeShopDomain('admin.shopify.com/store/My-Store/'))
            .toBe('my-store.myshopify.com');
    });

    test('strips protocol, path, query, and whitespace from store domains', () => {
        expect(normalizeShopDomain('https://mystore.myshopify.com/'))
            .toBe('mystore.myshopify.com');
        expect(normalizeShopDomain('  http://MyStore.myshopify.com/admin?foo=1  '))
            .toBe('mystore.myshopify.com');
    });

    test('returns empty string for blank inputs', () => {
        expect(normalizeShopDomain('')).toBe('');
        expect(normalizeShopDomain('   ')).toBe('');
        expect(normalizeShopDomain(null)).toBe('');
    });
});

describe('connectShopify', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    test('normalizes admin.shopify.com URL before calling Shopify Admin API', async () => {
        axios.get.mockResolvedValue({ data: { shop: { name: 'Rudra Store' } } });
        Integration.findOneAndUpdate.mockResolvedValue({
            platform: 'shopify',
            shopUrl: 'rudra-9zvh4hyv.myshopify.com',
            status: 'active',
        });

        const req = {
            user: { _id: 'user-1' },
            body: {
                shopUrl: 'https://admin.shopify.com/store/rudra-9zvh4hyv',
                accessToken: '  shpat_test_token  ',
            },
        };
        const res = makeRes();

        await connectShopify(req, res);

        expect(axios.get).toHaveBeenCalledWith(
            'https://rudra-9zvh4hyv.myshopify.com/admin/api/2024-01/shop.json',
            { headers: { 'X-Shopify-Access-Token': 'shpat_test_token' } }
        );
        expect(Integration.findOneAndUpdate).toHaveBeenCalledWith(
            { userId: 'user-1', platform: 'shopify' },
            { shopUrl: 'rudra-9zvh4hyv.myshopify.com', accessToken: 'shpat_test_token', status: 'active' },
            { new: true, upsert: true }
        );
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            message: 'Shopify connected successfully!',
        }));
    });

    test('returns 400 when shop URL or token is missing', async () => {
        const res = makeRes();
        await connectShopify({ user: { _id: 'user-1' }, body: { shopUrl: '  ', accessToken: 'shpat_x' } }, res);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(axios.get).not.toHaveBeenCalled();
    });

    test('returns 400 and logs error when store domain returns 404', async () => {
        axios.get.mockRejectedValue({
            response: { status: 404, data: { errors: 'Not Found' } },
            message: 'Request failed with status code 404',
        });

        const res = makeRes();
        await connectShopify({
            user: { _id: 'user-1' },
            body: { shopUrl: 'missing-store.myshopify.com', accessToken: 'shpat_x' },
        }, res);

        expect(logger.error).toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({
            message: 'Could not reach Shopify store "missing-store.myshopify.com". Please use your *.myshopify.com domain.',
        });
    });

    test('returns 401 and logs error when Shopify rejects credentials', async () => {
        axios.get.mockRejectedValue({
            response: { status: 401, data: { errors: '[API] Invalid API key or access token' } },
            message: 'Request failed with status code 401',
        });

        const res = makeRes();
        await connectShopify({
            user: { _id: 'user-1' },
            body: { shopUrl: 'rudra-9zvh4hyv.myshopify.com', accessToken: 'shpat_bad' },
        }, res);

        expect(logger.error).toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(401);
        expect(res.json).toHaveBeenCalledWith({
            message: 'Invalid Shopify credentials or missing API access scopes.',
        });
    });
});

describe('shouldUseMockMode', () => {
    const originalEnv = process.env.SHOPIFY_MOCK;

    afterEach(() => {
        if (originalEnv === undefined) {
            delete process.env.SHOPIFY_MOCK;
        } else {
            process.env.SHOPIFY_MOCK = originalEnv;
        }
    });

    test('uses live mode when credentials exist and SHOPIFY_MOCK is unset', () => {
        delete process.env.SHOPIFY_MOCK;
        expect(shouldUseMockMode({ shopUrl: 'rudra-9zvh4hyv.myshopify.com', accessToken: 'shpat_live' })).toBe(false);
    });

    test('uses mock mode when credentials are missing and SHOPIFY_MOCK is unset', () => {
        delete process.env.SHOPIFY_MOCK;
        expect(shouldUseMockMode({ shopUrl: 'test.myshopify.com' })).toBe(true);
        expect(shouldUseMockMode(null)).toBe(true);
    });

    test('respects explicit SHOPIFY_MOCK=true and SHOPIFY_MOCK=false', () => {
        process.env.SHOPIFY_MOCK = 'true';
        expect(shouldUseMockMode({ shopUrl: 'a.myshopify.com', accessToken: 'shpat_live' })).toBe(true);

        process.env.SHOPIFY_MOCK = 'false';
        expect(shouldUseMockMode({ shopUrl: 'a.myshopify.com' })).toBe(false);
    });
});
