import { Router, type IRouter } from "express";
import healthRouter from "./health";
import umsatzRouter from "./umsatz";
import sumupRouter from "./sumup";
import guestsRouter from "./guests";
import adminRouter from "./admin";
import cardReconciliationRouter from "./cardReconciliation";

const router: IRouter = Router();

router.use(healthRouter);
router.use(umsatzRouter);
router.use(sumupRouter);
router.use(guestsRouter);
router.use(adminRouter);
router.use(cardReconciliationRouter);

export default router;
