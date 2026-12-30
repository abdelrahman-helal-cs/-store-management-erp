# Navigation: five groups instead of eleven flat items

The sidebar is the map of the program. Eleven flat items made the shop owner
scan the whole list for the screen he uses every hour, and they hid the fact
that the program covers several businesses.

## Groups

| Group | Items | Why together |
| --- | --- | --- |
| الرئيسية | لوحة التحكم | the one screen opened on every start |
| المبيعات | فاتورة بيع جديدة، المبيعات والفواتير، العملاء، الأقساط | a sale, the register of sales, the buyer, and the payments that follow |
| المشتريات والمخزون | فاتورة شراء جديدة، فواتير المشتريات، الأصناف والمخزون، الأقسام والتصنيفات، الموردون | buying something and putting it on the shelf is one movement |
| المالية | الخزينة والحسابات، المصروفات، التقارير المالية | money in, money out, and the reading of both |
| الإعدادات | المنشآت والفروع، المستخدمون والصلاحيات، النسخ الاحتياطي، الإعدادات العامة | touched rarely, and deliberately away from daily work |

Rules the layout follows:

* a group folds from its header and remembers that choice (localStorage, `vt.nav.collapsed`);
* the group holding the current page is marked with an accent dot even when it is folded, and opens itself when you land on one of its pages;
* on a window narrower than 1200px the groups fold instead of shrinking the labels, and only the group you are working in stays open;
* below 900px the sidebar becomes a drawer behind the menu button;
* all five groups fit above the fold at 768px of height, which is the small shop screen.

## Top bar

* **Quick actions**: بيع، شراء، عميل. One click each, always in the same place.
* **Business switcher**: always visible, never inside settings. It reads the active business from `settings.activeBusinessId`, tells the data layer through `db.setBusiness(id)`, and every business-scoped row written afterwards carries that `business_id`.
* Search and the overdue-installment badge keep their place; the date and time hide below 1360px so the actions never get pushed out.

## Pages added so the groups are not empty promises

| Page | Data it reads |
| --- | --- |
| الموردون | `suppliers` plus the supplier names written on purchase invoices, so a supplier typed once is already in the list |
| الخزينة والحسابات | paid amounts on sales, paid amounts on purchases, expenses; outstanding in both directions |
| المنشآت والفروع | `businesses`; add, edit, switch |
| المستخدمون والصلاحيات | `users` and `user_business`; roles, scope per business, password state |
| الإعدادات العامة | store fields, the three directions, the database and backup paths, versions |

The old settings modal stays in the file for any screen that still calls it; the
sidebar now opens the settings page instead.

## Still on the compatibility layer

Every page still reaches the database through `dbShim.js`. The shim answers the
calls the old screens make, so the whole UI runs on SQLite, but no page has been
rewritten to a repository yet. The first one to move is purchase invoices.
