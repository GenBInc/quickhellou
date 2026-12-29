# Test data for the console end-to-end run: one operator and one widget.
from accounts.models import Profile, User
from dashboard.models import ClientBoard, Widget, WidgetTemplate
board = ClientBoard.objects.create()
op = User.objects.create_user('op@example.com', password='pw-e2e-123')
op.client_board = board; op.is_admin = True; op.save(); op.set_as_default_admin()
Profile.objects.create(user=op, full_name='Anna Operator')
w = Widget.objects.create(name='Shop', url='http://shop.test', client_board=board,
                          template=WidgetTemplate.objects.first() or WidgetTemplate.objects.create(name='t'))
open('/work/uuid.txt', 'w').write(str(w.uuid))
