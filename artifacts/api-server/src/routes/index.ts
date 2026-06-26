import { Router, type IRouter } from "express";
import healthRouter from "./health";
import umsatzRouter from "./umsatz";

const router: IRouter = Router();

router.use(healthRouter);
router.use(umsatzRouter);

export default router;
