import { Router, type IRouter } from "express";
import healthRouter from "./health";
import umsatzRouter from "./umsatz";
import sumupRouter from "./sumup";
import guestsRouter from "./guests";
import adminRouter from "./admin";

const router: IRouter = Router();

router.use(healthRouter);
router.use(umsatzRouter);
router.use(sumupRouter);
router.use(guestsRouter);
router.use(adminRouter);

export default router;
