import assert from "assert";
import mongoose from "mongoose";
import { connectSafeTestDb } from "./testHelpers";
import { User, UserRole, UserStatus } from "../models/User";
import { Category, CategoryStatus } from "../models/Category";
import { Product } from "../models/Product";
import { AuditLog } from "../models/AuditLog";
import { updateProduct } from "../controllers/adminCatalogController";
import { exportCustomersCSV } from "../controllers/adminCustomerController";
import { exportAdminInvoicesCsv } from "../controllers/adminOperationsController";
import {
  downloadCaWorkbookXlsx,
  downloadFocusedXlsx,
  downloadAccountingCsv,
} from "../controllers/adminGstController";

function makeMockRes() {
  let statusCode = 200;
  let body: any = null;
  const headers: Record<string, string> = {};
  const res: any = {
    status(s: number) {
      statusCode = s;
      return res;
    },
    json(b: any) {
      body = b;
      return res;
    },
    send(b: any) {
      body = b;
      return res;
    },
    setHeader(k: string, v: string) {
      headers[k] = v;
    },
    get statusCode() {
      return statusCode;
    },
    get body() {
      return body;
    },
  };
  return res;
}

async function runBatchBTests() {
  await connectSafeTestDb();
  const db = mongoose.connection.db!;
  await db.dropDatabase();

  try {
    const admin = await User.create({
      name: "BatchB Admin",
      email: "batchb-admin@example.com",
      role: UserRole.SUPER_ADMIN,
      status: UserStatus.ACTIVE,
      emailVerified: true,
    });

    const cat = await Category.create({
      name: "BatchB Cat",
      slug: "batchb-cat",
      status: CategoryStatus.ACTIVE,
    });

    const product = await Product.create({
      name: "BatchB Kurta",
      slug: "batchb-kurta",
      description: "Test kurta",
      categoryId: cat._id,
      basePrice: 1200,
      mrp: 1500,
      images: ["https://example.com/k.jpg"],
      variants: [
        { size: "M", color: "Ivory", sku: "BB-KURTA-M", stock: 10, additionalPrice: 0 },
      ],
    });

    // Simulate a concurrent sale reducing live DB stock from 10 -> 7 before admin saves stale form
    await Product.updateOne(
      { _id: product._id, "variants.sku": "BB-KURTA-M" },
      { $set: { "variants.$.stock": 7 } }
    );

    const reqUpdate: any = {
      params: { id: product._id.toString() },
      user: { id: admin._id.toString(), role: UserRole.SUPER_ADMIN },
      body: {
        name: "BatchB Kurta Updated",
        variants: [
          {
            _id: (product.variants[0] as any)._id.toString(),
            size: "M",
            color: "Ivory",
            sku: "BB-KURTA-M",
            stock: 10, // stale form value
            additionalPrice: 0,
          },
          {
            size: "L",
            color: "Ivory",
            sku: "BB-KURTA-L",
            stock: 15, // brand-new variant with initial stock
            additionalPrice: 0,
          },
        ],
      },
    };
    const resUpdate = makeMockRes();
    let updateErr: any = null;
    await updateProduct(reqUpdate, resUpdate, (e: any) => {
      updateErr = e;
    });
    assert.strictEqual(updateErr, null, `updateAdminProduct must not error: ${updateErr?.message}`);
    assert.strictEqual(resUpdate.statusCode, 200);

    const updatedProduct = await Product.findById(product._id).lean();
    assert(updatedProduct, "Product must exist");
    const mVar = updatedProduct!.variants.find((v: any) => v.sku === "BB-KURTA-M");
    const lVar = updatedProduct!.variants.find((v: any) => v.sku === "BB-KURTA-L");
    assert.strictEqual(mVar?.stock, 7, "Existing variant stock must preserve live DB value (7)");
    assert.strictEqual(lVar?.stock, 15, "New variant initial stock (15) must be saved");

    // Verify export handlers write AuditLog rows with entityId
    const reqExport: any = {
      user: { id: admin._id.toString(), role: UserRole.SUPER_ADMIN },
      query: {},
      params: { kind: "sales-register" },
    };

    await exportCustomersCSV(reqExport, makeMockRes());
    await exportAdminInvoicesCsv(reqExport, makeMockRes(), (e: any) => { if (e) throw e; });
    await downloadAccountingCsv(reqExport, makeMockRes(), (e: any) => { if (e) throw e; });
    await downloadCaWorkbookXlsx(reqExport, makeMockRes(), (e: any) => { if (e) throw e; });
    await downloadFocusedXlsx(reqExport, makeMockRes(), (e: any) => { if (e) throw e; });

    const expectedActions = [
      "ADMIN_CUSTOMERS_CSV_EXPORTED",
      "ADMIN_INVOICES_CSV_EXPORTED",
      "ADMIN_GST_SALES_REGISTER_CSV_EXPORTED",
      "ADMIN_GST_CA_WORKBOOK_EXPORTED",
      "ADMIN_GST_FOCUSED_XLSX_EXPORTED",
    ];
    for (const action of expectedActions) {
      const log = await AuditLog.findOne({ action }).lean();
      assert(log, `AuditLog row must exist for ${action}`);
      assert(log!.entityId, `AuditLog entityId must be set for ${action}`);
    }

    console.log("BATCH_B_RUNTIME_TESTS_PASSED");
  } finally {
    await db.dropDatabase();
    await mongoose.disconnect();
  }
}

runBatchBTests().catch((err) => {
  console.error("BATCH_B_RUNTIME_TESTS_FAILED:", err);
  process.exit(1);
});
