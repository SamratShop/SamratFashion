import dotenv from 'dotenv';
dotenv.config({ path: '../.env' });
dotenv.config();

import mongoose from 'mongoose';
import { Refund } from '../models/Refund';

/**
 * Read-only pre-deploy check for duplicate OFFLINE_MANUAL manualReferenceId values
 * in `refunds`. Never deletes or modifies any records.
 */
async function checkDuplicateOfflineRefundRefs() {
  const uri = process.env.MONGODB_URI || process.env.Mongodb_URI;
  if (!uri) {
    console.error('MONGODB_URI is not set.');
    process.exit(1);
  }

  await mongoose.connect(uri);
  try {
    const exactDuplicates = await Refund.aggregate([
      {
        $match: {
          refundMode: 'OFFLINE_MANUAL',
          manualReferenceId: { $exists: true, $type: 'string', $ne: '' },
        },
      },
      {
        $group: {
          _id: '$manualReferenceId',
          count: { $sum: 1 },
          refundIds: { $push: '$_id' },
          orderIds: { $push: '$orderId' },
        },
      },
      { $match: { count: { $gt: 1 } } },
    ]);

    const caseInsensitiveDuplicates = await Refund.aggregate([
      {
        $match: {
          refundMode: 'OFFLINE_MANUAL',
          manualReferenceId: { $exists: true, $type: 'string', $ne: '' },
        },
      },
      {
        $group: {
          _id: { $toUpper: { $trim: { input: '$manualReferenceId' } } },
          count: { $sum: 1 },
          rawRefs: { $push: '$manualReferenceId' },
          refundIds: { $push: '$_id' },
        },
      },
      { $match: { count: { $gt: 1 } } },
    ]);

    if (exactDuplicates.length === 0 && caseInsensitiveDuplicates.length === 0) {
      console.log('OK: No duplicate OFFLINE_MANUAL manualReferenceId values found in refunds.');
    } else {
      console.error('DUPLICATES FOUND — resolve these before relying on uniq_offline_manual_refund_ref:');
      console.error(JSON.stringify({ exactDuplicates, caseInsensitiveDuplicates }, null, 2));
      process.exitCode = 1;
    }
  } finally {
    await mongoose.disconnect();
  }
}

checkDuplicateOfflineRefundRefs().catch((err) => {
  console.error('Failed to check duplicate offline refund references:', err);
  process.exit(1);
});
