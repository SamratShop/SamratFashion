import mongoose, { Document, Schema } from 'mongoose';
import { redactAuditMetadata } from '../utils/auditMetadataRedactor';

export interface IAuditLog extends Document {
  actorId: mongoose.Types.ObjectId;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: mongoose.Types.ObjectId;
  metadata?: any;
  createdAt: Date;
  updatedAt: Date;
}

const AuditLogSchema = new Schema<IAuditLog>(
  {
    actorId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    actorRole: { type: String, required: true },
    action: { type: String, required: true, index: true },
    entityType: { type: String, required: true, index: true },
    entityId: { type: Schema.Types.ObjectId, required: true, index: true },
    metadata: { type: Schema.Types.Mixed },
  },
  { timestamps: true }
);

AuditLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 365 * 24 * 60 * 60 });

AuditLogSchema.pre('save', function () {
  if (this.metadata !== undefined) {
    this.metadata = redactAuditMetadata(this.metadata);
  }
});

(AuditLogSchema as any).pre('insertMany', function (docs: any[]) {
  if (Array.isArray(docs)) {
    for (const doc of docs) {
      if (doc && doc.metadata !== undefined) {
        doc.metadata = redactAuditMetadata(doc.metadata);
      }
    }
  }
});

export const AuditLog = mongoose.model<IAuditLog>('AuditLog', AuditLogSchema);
