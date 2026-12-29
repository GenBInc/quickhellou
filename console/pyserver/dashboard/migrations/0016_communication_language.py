from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('dashboard', '0015_live_calls'),
    ]

    operations = [
        migrations.AddField(
            model_name='communication',
            name='language',
            field=models.CharField(blank=True, default='', max_length=8),
        ),
    ]
