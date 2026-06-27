import { Router, type IRouter } from "express";
import healthRouter from "./health";
import umsatzRouter from "./umsatz";
import sumupRouter from "./sumup";

const router: IRouter = Router();

router.use(healthRouter);
router.use(umsatzRouter);
router.use(sumupRouter);

export default router;
