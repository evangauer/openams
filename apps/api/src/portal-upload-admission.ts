import express, {
  type Request,
  type Response,
  type NextFunction,
} from "express";
import { AmsError } from "./repository.js";

const readBody = express.raw({
  type: "application/octet-stream",
  limit: "20mb",
  inflate: false,
});
let active = 0;

// Keep the reservation until storage and every downstream operation has settled,
// including when the client disconnects before the save completes.
export function boundedPortalUpload(
  save: (req: Request, res: Response, next: NextFunction) => unknown,
) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (active >= 2) {
      res.set("Retry-After", "2");
      return next(
        new AmsError(503, "upload_busy", "Uploads are busy. Retry shortly."),
      );
    }
    active++;
    try {
      await new Promise<void>((resolve, reject) => {
        readBody(req, res, (error) => (error ? reject(error) : resolve()));
      });
      await save(req, res, next);
    } catch (error) {
      next(error);
    } finally {
      active--;
    }
  };
}
