import express from "express";
import nunjucks from "nunjucks";
import authRouter from "./auth";
import xrpcRouter from "./xrpc";
import adminRouter from "./admin";
import aclRouter from "./acl";
import session from "express-session";
import { ExpressSessionStore } from "../db/repository/session";
import { getConfig } from "../config";
import compression from "compression";
import { optionalUser } from "../middleware/auth";
import { userHasWriteAtScopes } from "../db/repository/user";
import { FixedAuditLogEntry, typedRender } from "../util/typedViews";
import { parseAtUri } from "../util/atprotoTools";
import { getAuditLogs } from "../db/repository/auditLogs";
import { sqliteDateToUTC } from "../util/dates";

const app = express();
app.use(compression());

if (!getConfig().oauth.isLocalhostDev) {
  app.set("trust proxy", 1);
}

app.use(
  session({
    secret: getConfig().express.sessionSecret,
    store: new ExpressSessionStore(),
    resave: true,
    saveUninitialized: false,
    cookie: {
      maxAge: 1000 * 60 * 60 * 24 * 30,
    },
  }),
);

app.engine("html.njk", nunjucks.render);
app.set("view engine", "html.njk");
const njk = nunjucks.configure("views", {
  autoescape: true,
  express: app,
  noCache: true,
});
njk.addFilter("json", (context) => JSON.stringify(context));
njk.addFilter("jsonF", (context) => JSON.stringify(context, null, 2));
njk.addFilter("parseAtUri", (context) => parseAtUri(context));

// View renderer helpers
app.use((req, res, next) => {
  njk.addGlobal("global_nav", {
    path: req.path,
    is_logged_in: !!req.session?.loggedInDid,
    logged_in_did: req.session?.loggedInDid,
    logged_in_handle: req.session?.loggedInHandle ?? req.session?.loggedInDid,
  });
  res.typedRender = (view, locals) => typedRender(res, view, locals);
  next();
});

app.use((req, res, next) => {
  // Redirect localhost dev to 127.0.0.1 cause it breaks bsky login
  if (req.host == "localhost:3000") {
    res.redirect("http://127.0.0.1:3000");
  } else {
    next();
  }
});

app.use(authRouter);
app.use("/xrpc", xrpcRouter);
app.use("/admin", adminRouter);
app.use("/acl", aclRouter);

app.get("/", optionalUser, async (req, res) => {
  let recentActionsFixedDates: FixedAuditLogEntry[] = [];
  if (req.user?.userDid) {
    // Fetch and display recent actions so you don't have to dig in to ACLs
    const recentActions = await getAuditLogs(
      { targetDid: req.user.userDid },
      10,
      true,
    );
    recentActionsFixedDates = recentActions.map((m) => ({
      ...m,
      createdAt: sqliteDateToUTC(m.createdAt),
    }));
  }

  res.typedRender("index/index", {
    loggedInDid: req.session.loggedInDid,
    loggedInHandle: req.user?.userRecord?.handle,
    recentActions: recentActionsFixedDates,
    atReadOnly: !userHasWriteAtScopes(req.user?.userRecord),
  });
});

export default app;
