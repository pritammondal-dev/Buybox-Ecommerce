import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { useAuthStore } from "../../src/stores/auth.store.js";
import { useAddressStore } from "../../src/stores/address.store.js";
import { useWishlistStore } from "../../src/stores/wishlist.store.js";
import { useCartStore } from "../../src/stores/cart.store.js";
import { tokenManager } from "../../src/lib/auth/token-manager.js";
import { vendorTokenManager } from "../../src/lib/auth/vendor-token-manager.js";
import { resolveAuthContext } from "../../src/lib/api/axios.js";
import { vendorService } from "../../src/services/vendor.service.js";

describe("BUYBOX-APPLICATION-STABILIZATION-07 Frontend Unit Verification", () => {
  beforeEach(() => {
    useAuthStore.getState().clearAuth();
    useAddressStore.getState().clear();
    useWishlistStore.getState().clearServerWishlist();
    useCartStore.getState().clearServerCart();
  });

  describe("Issue 2: Customer Logout & Session Isolation", () => {
    test("customerLogout() completely clears address, wishlist, and cart stores", async () => {
      // Simulate populated Customer A state
      useAuthStore.setState({
        isAuthenticated: true,
        isCustomerAuthenticated: true,
        user: { id: "cust-A", email: "custA@example.com", role: "customer" },
        customerUser: { id: "cust-A", email: "custA@example.com" },
      });
      tokenManager.setAccessToken("token-cust-A");

      useAddressStore.setState({
        addresses: [{ _id: "addr-1", fullName: "Customer A", city: "Bengaluru" }],
        selectedAddressId: "addr-1",
        isHydrated: true,
      });

      useWishlistStore.setState({
        serverWishlist: { items: [{ _id: "wish-1", productId: "prod-1" }] },
      });

      useCartStore.setState({
        serverCart: { items: [{ _id: "cart-1", productVariantId: "var-1", quantity: 1 }] },
      });

      // Verify before state is populated
      assert.equal(useAddressStore.getState().addresses.length, 1);
      assert.equal(useAddressStore.getState().selectedAddressId, "addr-1");
      assert.notEqual(useWishlistStore.getState().serverWishlist, null);
      assert.notEqual(useCartStore.getState().serverCart, null);

      // Perform Customer Logout
      await useAuthStore.getState().customerLogout();

      // Verify after state is completely reset and isolated
      assert.equal(useAuthStore.getState().isAuthenticated, false);
      assert.equal(useAuthStore.getState().isCustomerAuthenticated, false);
      assert.equal(useAuthStore.getState().user, null);
      assert.equal(useAuthStore.getState().customerUser, null);
      assert.equal(tokenManager.hasAccessToken(), false);

      // Verify that addresses, wishlist, and cart are purged
      assert.deepEqual(useAddressStore.getState().addresses, []);
      assert.equal(useAddressStore.getState().selectedAddressId, null);
      assert.equal(useWishlistStore.getState().serverWishlist, null);
      assert.equal(useCartStore.getState().serverCart, null);
    });

    test("clearAuth() resets all auth credentials, address, wishlist, and cart stores", () => {
      useAddressStore.setState({
        addresses: [{ _id: "addr-2", city: "Mumbai" }],
        selectedAddressId: "addr-2",
      });
      useWishlistStore.setState({
        serverWishlist: { items: [{ _id: "wish-2" }] },
      });
      useCartStore.setState({
        serverCart: { items: [{ _id: "cart-2" }] },
      });

      useAuthStore.getState().clearAuth();

      assert.deepEqual(useAddressStore.getState().addresses, []);
      assert.equal(useAddressStore.getState().selectedAddressId, null);
      assert.equal(useWishlistStore.getState().serverWishlist, null);
      assert.equal(useCartStore.getState().serverCart, null);
    });
  });

  describe("Issue 3 & Context Resolution: axios resolveAuthContext", () => {
    test("resolves admin context for /orders/admin/... and /packing-slip routes", () => {
      assert.equal(resolveAuthContext({ url: "/orders/admin/123" }), "admin");
      assert.equal(resolveAuthContext({ url: "/orders/123/packing-slip" }), "admin");
      assert.equal(resolveAuthContext({ url: "/shipments/456/packing-slip" }), "admin");
      assert.equal(resolveAuthContext({ url: "/admin/dashboard" }), "admin");
      assert.equal(resolveAuthContext({ url: "/superadmin/system" }), "admin");
    });

    test("resolves vendor context for vendor routes", () => {
      assert.equal(resolveAuthContext({ url: "/vendor/auth/login" }), "vendor");
      assert.equal(resolveAuthContext({ url: "/analytics/vendor/overview" }), "vendor");
      assert.equal(resolveAuthContext({ url: "/orders/vendor" }), "vendor");
    });

    test("resolves customer context for storefront routes", () => {
      assert.equal(resolveAuthContext({ url: "/cart" }), "customer");
      assert.equal(resolveAuthContext({ url: "/checkout" }), "customer");
      assert.equal(resolveAuthContext({ url: "/customers/me" }), "customer");
      assert.equal(resolveAuthContext({ url: "/products" }), "customer");
    });
  });

  describe("Issue 4: Vendor Single-Attempt Login", () => {
    test("vendorLogin sets vendorUser, isVendorAuthenticated, and isVendorInitialized", async () => {
      // Mock vendorService.login
      const originalLogin = vendorService.login;
      vendorService.login = async () => ({
        data: {
          user: {
            id: "vnd-1",
            email: "vendor@example.com",
            role: "vendor",
            roles: ["vendor"],
            firstName: "Vendor",
            lastName: "Owner",
          },
          accessToken: "mock-vendor-access-token",
        },
      });

      try {
        await useAuthStore.getState().vendorLogin({
          email: "vendor@example.com",
          password: "password123",
        });

        const state = useAuthStore.getState();
        assert.equal(state.isVendorAuthenticated, true);
        assert.equal(state.isVendorInitialized, true);
        assert.equal(state.isAuthenticated, true);
        assert.equal(state.isInitialized, true);
        assert.notEqual(state.vendorUser, null);
        assert.equal(state.vendorUser.email, "vendor@example.com");
        assert.equal(vendorTokenManager.getAccessToken(), "mock-vendor-access-token");
      } finally {
        vendorService.login = originalLogin;
      }
    });
  });
});
