import mongoose, { Document, Schema } from "mongoose";

export interface ICounter extends Document {
  name: string;
  value: number;
}

const counterSchema = new Schema<ICounter>({
  name: { type: String, required: true, unique: true },
  value: { type: Number, default: 0 },
});

export const Counter = mongoose.model<ICounter>("Counter", counterSchema);

/**
 * Atomically fetch-and-increment a named sequence. `seed` is applied on first
 * insert so new sequences never collide with numbers handed out by the legacy
 * count-based scheme.
 */
export const incrementCounter = async (
  name: string,
  seed: number,
  session?: mongoose.ClientSession
): Promise<number> => {
  const updated = await Counter.findOneAndUpdate(
    { name },
    { $inc: { value: 1 } },
    { returnDocument: 'after', session }
  );
  if (updated) {
    return updated.value;
  }
  try {
    const created = await Counter.create([{ name, value: seed + 1 }], session ? { session } : undefined);
    return created[0].value;
  } catch (err: unknown) {
    const retry = await Counter.findOneAndUpdate(
      { name },
      { $inc: { value: 1 } },
      { returnDocument: 'after', upsert: true, session }
    );
    return retry!.value;
  }
};
